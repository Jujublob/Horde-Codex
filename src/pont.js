// Pont Discord (/pont) : Blobot écoute en continu tous les salons nommés « ai » (peu importe le
// serveur). Un humain qui écrit « blobot » (ou @Blobot) dans un de ces salons reçoit une réponse
// d'IA via chat() — avec le prompt léger PONT_PROMPT (pas de terminal/fichiers/agents).
// Plusieurs demandes en même temps : 2 IA max en parallèle, sur deux modèles différents
// (modèle 1 = modèle courant /use, modèle 2 = /pont2 ; défaut : un autre favori).
// Pendant qu'une IA prépare sa réponse, le bot affiche « … est en train d'écrire ».
import chalk from 'chalk';
import { chat, discordCfg, discordMe, discordListChannels, discordFetchMessages, discordFetchMessage, discordSend, discordTyping, hordeOnlineModels } from './api.js';
import { parseRef, shortName } from './models.js';
import { S } from './agent.js';
import { PONT_PROMPT } from './config.js';
import { getPontKeys, setPontKey, maskKey } from './settings.js';

const PONT_CHANNEL = 'ai';        // nom du salon ponté, insensible à la casse, tous serveurs
const PONT_POLL_MS = 3000;
const PONT_RESCAN_MS = 60000;     // re-scan des salons « ai » (nouveau serveur, salon renommé)
const PONT_TYPING_MS = 8000;      // l'indicateur d'écriture expire après ~10 s chez Discord
const PONT_MAX_CONCURRENT = 2;
const PONT_MEMORY = 5;            // mémoire : jusqu'à 5 derniers messages, selon la place en tokens

// Workers AI Horde gratuits : max 512 tokens sans kudos (prompt + réponse). Limites serrées pour
// les modèles Horde : réponse 384, prompt 480 — la mémoire remplit ce qui reste, du plus récent
// au plus ancien (pas de nombre fixe de messages). Les autres fournisseurs gardent le défaut.
// Réponse 720 : vérifié en réel, Horde accepte jusqu'à ~752 tokens sans kudos (768 = erreur).
const pontLimits = (ref) => (parseRef(ref).provider === 'horde' ? { prompt: 480, reply: 720 } : null);

const B = { on: false, timer: null, rescan: 0, botId: null, chans: new Map(), lastId: new Map(), history: new Map(), queue: [], busy: 0, busyModels: new Set(), bad: new Map() };
let model2 = null;

// Modèles en échec (hors ligne, erreur API) : exclus 10 min pour ne pas répéter l'erreur.
const BAD_MS = 10 * 60 * 1000;
const isBad = (ref) => (B.bad.get(ref) || 0) > Date.now();
const markBad = (ref) => { B.bad.set(ref, Date.now() + BAD_MS); console.log(chalk.gray(`🌉 modèle mis de côté 10 min : ${shortName(ref)}`)); };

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
      if (m.author?.id === B.botId) continue; // jamais ses propres messages
      const isBot = !!m.author?.bot;
      const content = m.content || '';
      const pinged = Array.isArray(m.mentions) && m.mentions.some(u => u.id === B.botId);
      const saysBlobot = /blobot/i.test(content);
      // Réponse à un message : on va chercher le message cité (contexte + déclencheur éventuel)
      const refId = m.reference?.message_id || null;
      let refMsg = null;
      if (refId) refMsg = sorted.find(x => String(x.id) === String(refId)) || await discordFetchMessage(c.id, refId);
      const replyToBot = !!(refMsg && refMsg.author?.id === B.botId);
      const text = cleanForPrompt(content, B.botId).slice(0, 1500);
      if (!text) continue;
      // Commande du bot : « blobot clé ... » (jamais envoyée à l'IA, jamais en mémoire)
      const cmd = /^(cl[ée]|key)\s*(.*)$/i.exec(text);
      if (cmd) { pontKeyCommand(c.id, m.author?.username || "quelqu'un", m.author?.id, cmd[2].trim()); continue; }
      // Déclencheurs : « blobot », ping, ou réponse à un message de Blobot. Pour les AUTRES
      // bots, il faut un déclencheur explicite (pas la simple réponse) : anti-boucle.
      const trigger = saysBlobot || pinged || (replyToBot && !isBot);
      if (!trigger) {
        // Vu sans y répondre : les messages des autres (bots compris) nourrissent la mémoire
        const hist = channelHistory(c.id);
        hist.push({ role: 'user', content: `${m.author?.username || "quelqu'un"} : ${text}`.slice(0, 800) });
        while (hist.length > PONT_MEMORY) hist.shift();
        continue;
      }
      const context = replyToBot && refMsg
        ? `[en réponse au message de ${refMsg.author?.username || '?'} : « ${cleanForPrompt(stripSubtext(refMsg.content || ''), B.botId).slice(0, 400)} »]\n`
        : '';
      B.queue.push({ chanId: c.id, chanLabel: `${c.guild}/${c.name}`, author: m.author?.username || "quelqu'un", authorId: m.author?.id, msgId: String(m.id), text, context });
    }
  }
  pump();
}

// Commande « blobot clé ... » : chaque utilisateur peut enregistrer SA clé API (Pollinations...).
// Elle remplace le niveau anonyme partagé pour SES réponses. Jamais renvoyée en clair.
function pontKeyCommand(chanId, author, authorId, arg) {
  if (!authorId) return;
  if (!arg) {
    const k = getPontKeys()[authorId];
    discordSend(chanId, `${author} : ta clé ${k ? `est enregistrée (${maskKey(k)})` : "n'est pas enregistrée (réponses sur le niveau anonyme partagé)"}. Envoie « blobot clé <ta clé> » pour l'ajouter, « blobot clé off » pour la retirer.`).catch(() => {});
    return;
  }
  if (/^off$/i.test(arg)) {
    setPontKey(authorId, null);
    discordSend(chanId, `${author} : clé retirée, retour au niveau anonyme partagé.`).catch(() => {});
    return;
  }
  if (!/^[A-Za-z0-9_.@-]{10,}$/.test(arg)) {
    discordSend(chanId, `${author} : ça ne ressemble pas à une clé API (ou trop courte). Vérifie et renvoie « blobot clé <ta clé> ».`).catch(() => {});
    return;
  }
  setPontKey(authorId, arg);
  console.log(chalk.hex('#5865f2')(`🌉 clé API enregistrée pour ${author} (${maskKey(arg)})`));
  discordSend(chanId, `${author} : ✔ clé enregistrée (${maskKey(arg)}) — tes réponses l'utiliseront, plus de niveau anonyme partagé.`).catch(() => {});
}

// Prend les demandes en file tant qu'il reste une place et un modèle disponible.
// 1re IA = modèle courant. 2e IA (et suivantes, si le 1er est occupé/échec) = modèle VÉRIFIÉ
// en ligne actuellement (/pont2 s'il est libre, sinon un modèle Horde en ligne, le moins chargé).
function pump() { pickAndRun().catch(e => console.log(chalk.red(`🌉 pont : ${e.message}`))); }

async function pickAndRun() {
  if (B.picking) return; // un seul sélecteur à la fois (évite de dépasser le max en parallèle)
  B.picking = true;
  try {
    while (B.on && B.busy < PONT_MAX_CONCURRENT && B.queue.length) {
      const ref = await pickFreeModel();
      if (!ref) break;
      B.busyModels.add(ref);
      runJob(B.queue.shift(), ref);
    }
  } finally { B.picking = false; }
}

async function pickFreeModel() {
  if (!isBad(S.model) && !B.busyModels.has(S.model)) return S.model;
  const m2 = model2 && model2 !== S.model ? model2 : null;
  if (m2 && !isBad(m2) && !B.busyModels.has(m2)) return m2;
  try {
    const online = await hordeOnlineModels();
    return online.find(id => !isBad(id) && !B.busyModels.has(id)) || null;
  } catch { return null; }
}

// Raisonnement de l'IA en sous-texte Discord (-# = petit texte gris), une ligne d'entête par ligne.
// Pas de plafond : le raisonnement complet est affiché (splitDiscord découpe si > 2000 chars).
function asSubtext(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  return t.split('\n').map(l => `-# ${l.trim()}`).join('\n');
}

// Retire le sous-texte (-# raisonnement) : quand on répond à un message, l'IA doit recevoir
// la réponse, pas le raisonnement qui l'accompagnait.
const stripSubtext = (s) => String(s || '').split('\n').filter(l => !/^-#/.test(l)).join('\n').trim();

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
  const userMsg = { role: 'user', content: `${job.context || ''}${job.author} : ${job.text}`.slice(0, 1600) };
  const hist = channelHistory(job.chanId);
  const promptChars = PONT_PROMPT.length + hist.reduce((a, m) => a + (m.content || '').length, 0) + userMsg.content.length;
  console.log(chalk.gray(`🌉 [pont ${job.chanLabel}] prompt : ${promptChars} chars · mémoire ${hist.length} msg(s) · limites ${JSON.stringify(pontLimits(ref) || 'défaut')}${job.authorId && getPontKeys()[job.authorId] ? ' · clé perso' : ''}`));
  try {
    // La clé API personnelle de l'auteur (si enregistrée) remplace le niveau anonyme partagé.
    const r = await chat(ref, [
      { role: 'system', content: PONT_PROMPT },
      ...hist,
      userMsg
    ], null, pontLimits(ref), job.authorId ? getPontKeys()[job.authorId] : undefined);
    const out = String(r?.text || '').trim();
    const reasoning = String(r?.reasoning || '').trim();
    if (out) {
      console.log(chalk.cyan(`🌉 [pont ${job.chanLabel}] réponse (${shortName(ref)}) : ${out.slice(0, 300).replace(/\n+/g, ' ⏎ ')}${out.length > 300 ? '…' : ''}`));
    } else if (reasoning || r?.finish === 'length') {
      // Le modèle a dépensé tout son budget sans répondre (raisonnement trop long) : il n'est
      // pas en panne, PAS de blacklist — on relance. En dernier recours, on montre au moins le
      // raisonnement (il a été généré, autant ne pas le perdre).
      if (B.on && (job.retries || 0) < 2) {
        console.log(chalk.yellow(`🌉 [pont ${job.chanLabel}] ${shortName(ref)} n'a pas fini de répondre (finish=${r?.finish ?? '?'}) — nouvelle tentative.`));
        B.queue.unshift({ ...job, retries: (job.retries || 0) + 1 });
        pump();
        return;
      }
      if (reasoning) {
        console.log(chalk.yellow(`🌉 [pont ${job.chanLabel}] toujours pas de réponse : envoi du raisonnement seul (sous-texte gris).`));
        await discordSend(job.chanId, asSubtext(reasoning), null, job.msgId);
        return;
      }
    } else {
      // Réponse vide : débogage complet pour trouver la cause côté API
      console.log(chalk.red(`🌉 [pont ${job.chanLabel}] RÉPONSE VIDE (${shortName(ref)} · finish=${r?.finish ?? '?'} · modèle ${ref})`));
      console.log(chalk.gray(`  ↳ brut : ${JSON.stringify(r?.raw ?? r ?? null)?.slice(0, 1200)}`));
    }
    const textOut = (out || '(réponse vide)') + (reasoning ? `\n${asSubtext(reasoning)}` : '');
    // La réponse est un REPLY Discord au message qui a déclenché Blobot (1re partie seulement ;
    // les suites d'une réponse longue partent en messages normaux à la suite).
    const parts = splitDiscord(textOut);
    for (let i = 0; i < parts.length; i++) await discordSend(job.chanId, parts[i], null, i === 0 ? job.msgId : null);
    hist.push(userMsg, { role: 'assistant', content: (out || '(réponse vide)').slice(0, 800) });
    while (hist.length > PONT_MEMORY) hist.shift();
  } catch (e) {
    markBad(ref);
    // Pas de répétition d'erreur : modèle mis de côté, nouvelle tentative avec un autre
    // modèle vérifié en ligne (2 essais max par message, puis seulement le message d'erreur).
    if (B.on && (job.retries || 0) < 2) {
      console.log(chalk.yellow(`🌉 [pont ${job.chanLabel}] ${shortName(ref)} en échec (${String(e.message).split('\n')[0].slice(0, 100)}) — nouvelle tentative avec un autre modèle en ligne.`));
      B.queue.unshift({ ...job, retries: (job.retries || 0) + 1 });
      pump();
      return;
    }
    console.log(chalk.red(`🌉 [pont ${job.chanLabel}] erreur (${shortName(ref)}) : ${e.message}`));
    discordSend(job.chanId, `⚠ ${e.message}`.slice(0, 500)).catch(() => {});
  } finally {
    clearInterval(typing);
    B.busyModels.delete(ref);
    B.busy--;
    pump();
  }
}
