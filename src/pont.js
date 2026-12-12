// Pont Discord (/pont) : Blobot écoute en continu tous les salons nommés « ai » (peu importe le
// serveur). Un humain qui écrit « blobot » (ou @Blobot) dans un de ces salons reçoit une réponse
// d'IA via chat() — avec le prompt léger PONT_PROMPT (pas de terminal/fichiers/agents).
// Plusieurs demandes en même temps : 2 IA max en parallèle, sur deux modèles différents
// (modèle 1 = modèle courant /use, modèle 2 = /pont2 ; défaut : un autre favori).
// Pendant qu'une IA prépare sa réponse, le bot affiche « … est en train d'écrire ».
import chalk from 'chalk';
import { chat, discordCfg, discordMe, discordListChannels, discordFetchMessages, discordSend, discordTyping } from './api.js';
import { parseRef, shortName } from './models.js';
import { S } from './agent.js';
import { PONT_PROMPT } from './config.js';

const PONT_CHANNEL = 'ai';        // nom du salon ponté, insensible à la casse, tous serveurs
const PONT_POLL_MS = 3000;
const PONT_RESCAN_MS = 60000;     // re-scan des salons « ai » (nouveau serveur, salon renommé)
const PONT_TYPING_MS = 8000;      // l'indicateur d'écriture expire après ~10 s chez Discord
const PONT_MAX_CONCURRENT = 2;
const PONT_MEMORY = 5;            // mémoire : jusqu'à 5 derniers messages, selon la place en tokens

// Workers AI Horde gratuits : max 512 tokens sans kudos (prompt + réponse). Limites serrées pour
// les modèles Horde : réponse 384, prompt 480 — la mémoire remplit ce qui reste, du plus récent
// au plus ancien (pas de nombre fixe de messages). Les autres fournisseurs gardent le défaut.
const pontLimits = (ref) => (parseRef(ref).provider === 'horde' ? { prompt: 480, reply: 384 } : null);

const B = { on: false, timer: null, rescan: 0, botId: null, chans: new Map(), lastId: new Map(), history: new Map(), queue: [], busy: 0, busyModels: new Set() };
let model2 = null;

export const pontOn = () => B.on;
export const pontSecondModel = () => model2;
export function setPontSecondModel(ref) { model2 = ref || null; }

// Modèle 1 = modèle courant (choisi via /live + /use). Modèle 2 = celui de /pont2, sinon un
// autre favori (pour que deux réponses simultanées n'utilisent jamais le même modèle).
function pontModels() {
  const first = S.model;
  const second = model2 && model2 !== first ? model2 : (S.favs.find(f => f !== first) || null);
  return [first, second].filter(Boolean);
}

export function pontStatus() {
  return {
    on: B.on,
    chans: [...B.chans.values()].map(c => `${c.guild}/${c.name}`),
    models: pontModels().map(m => shortName(m)),
    queue: B.queue.length,
    busy: B.busy
  };
}

// Démarre le pont : vérifie Discord, trouve les salons « ai », lance la boucle de polling.
export async function startPont() {
  if (B.on) return;
  discordCfg();
  B.botId = await discordMe();
  B.on = true;
  await rescanPont();
  B.rescan = Date.now();
  B.timer = setInterval(() => { pontTick().catch(e => console.log(chalk.red(`🌉 pont : ${e.message}`))); }, PONT_POLL_MS);
  B.timer.unref?.();
}

export function stopPont() {
  B.on = false;
  if (B.timer) clearInterval(B.timer);
  B.timer = null;
  B.queue = [];
  B.history.clear();
  console.log(chalk.yellow('🌉 Pont désactivé.'));
}

// (Re)trouve tous les salons texte nommés « ai » ; les nouveaux sont marqués « vu jusqu'ici »
// sans répondre à l'historique.
async function rescanPont() {
  const all = await discordListChannels();
  const hit = all.filter(c => c.name.toLowerCase() === PONT_CHANNEL);
  for (const c of hit) {
    if (!B.chans.has(c.id)) {
      B.chans.set(c.id, c);
      console.log(chalk.hex('#5865f2')(`🌉 pont : écoute de ${c.guild}/${c.name}`));
    }
  }
  for (const id of [...B.chans.keys()]) {
    if (!hit.some(c => c.id === id)) {
      console.log(chalk.gray(`🌉 pont : ${B.chans.get(id).guild}/${B.chans.get(id).name} n'est plus accessible`));
      B.chans.delete(id);
      B.lastId.delete(id);
    }
  }
  if (!B.chans.size) throw new Error(`aucun salon nommé « ${PONT_CHANNEL} » accessible au bot (crée-le, ou invite le bot sur le serveur).`);
}

// Nettoie un message pour le prompt : retire la mention <@id> et le mot « blobot ».
function cleanForPrompt(content, botId) {
  return String(content)
    .replace(new RegExp(`<@!?${botId}>`, 'gi'), ' ')
    .replace(/blobot/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function pontTick() {
  if (!B.on) return;
  if (Date.now() - B.rescan > PONT_RESCAN_MS) { B.rescan = Date.now(); try { await rescanPont(); } catch {} }
  for (const c of B.chans.values()) {
    const after = B.lastId.get(c.id);
    let msgs;
    try { msgs = await discordFetchMessages(c.id, { after, limit: 20 }); }
    catch { continue; } // salon supprimé ou droits manquants : on retentera au prochain tour
    const sorted = (Array.isArray(msgs) ? msgs : []).sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? 1 : -1));
    if (!after) {
      // premier passage sur ce salon : on marque le point de départ sans répondre au passé
      B.lastId.set(c.id, sorted.length ? String(sorted[sorted.length - 1].id) : '0');
      continue;
    }
    if (sorted.length) B.lastId.set(c.id, String(sorted[sorted.length - 1].id));
    for (const m of sorted) {
      if (m.author?.bot || m.author?.id === B.botId) continue;
      const content = m.content || '';
      const hit = /blobot/i.test(content) || (Array.isArray(m.mentions) && m.mentions.some(u => u.id === B.botId));
      if (!hit) continue;
      const text = cleanForPrompt(content, B.botId).slice(0, 1500);
      if (!text) continue;
      B.queue.push({ chanId: c.id, chanLabel: `${c.guild}/${c.name}`, author: m.author?.username || 'quelqu\\u2019un', text });
    }
  }
  pump();
}

// Prend les demandes en file tant qu'il reste une place et un modèle libre.
function pump() {
  const models = pontModels();
  while (B.busy < PONT_MAX_CONCURRENT && B.queue.length && B.busyModels.size < models.length) {
    const ref = models.find(m => !B.busyModels.has(m)) || models[0];
    B.busyModels.add(ref);
    runJob(B.queue.shift(), ref);
  }
}

// Découpe une réponse en morceaux ≤ 2000 caractères, en coupant de préférence entre les lignes.
function splitDiscord(text) {
  if (text.length <= 2000) return [text];
  const parts = [];
  let rest = text;
  while (rest.length > 2000) {
    let cut = rest.lastIndexOf('\n', 2000);
    if (cut < 500) cut = 2000;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest) parts.push(rest);
  return parts;
}

// Mémoire du salon : les PONT_MEMORY derniers messages (demandes et réponses) servent de
// contexte à la réponse suivante. Tronqués, et remis à zéro si le pont s'arrête.
function channelHistory(chanId) {
  if (!B.history.has(chanId)) B.history.set(chanId, []);
  return B.history.get(chanId);
}

async function runJob(job, ref) {
  B.busy++;
  console.log(chalk.hex('#5865f2')(`🌉 [pont ${job.chanLabel}] ${job.author} → ${shortName(ref)} : ${job.text.slice(0, 80)}${job.text.length > 80 ? '…' : ''}`));
  const typing = setInterval(() => discordTyping(job.chanId).catch(() => {}), PONT_TYPING_MS);
  typing.unref?.();
  discordTyping(job.chanId).catch(() => {});
  const userMsg = { role: 'user', content: `${job.author} : ${job.text}`.slice(0, 1600) };
  try {
    const r = await chat(ref, [
      { role: 'system', content: PONT_PROMPT },
      ...channelHistory(job.chanId),
      userMsg
    ], null, pontLimits(ref));
    const out = String(r?.text || '').trim() || '(réponse vide)';
    for (const part of splitDiscord(out)) await discordSend(job.chanId, part);
    const hist = channelHistory(job.chanId);
    hist.push(userMsg, { role: 'assistant', content: out.slice(0, 800) });
    while (hist.length > PONT_MEMORY) hist.shift();
    console.log(chalk.gray(`🌉 [pont ${job.chanLabel}] répondu (${shortName(ref)})`));
  } catch (e) {
    console.log(chalk.red(`🌉 [pont ${job.chanLabel}] erreur (${shortName(ref)}) : ${e.message}`));
    discordSend(job.chanId, `⚠ ${e.message}`.slice(0, 500)).catch(() => {});
  } finally {
    clearInterval(typing);
    B.busyModels.delete(ref);
    B.busy--;
    pump();
  }
}
