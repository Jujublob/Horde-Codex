import chalk from 'chalk';
import { API_URL, MODELS_URL, TIMEOUT_MS, TEMP_CODE, TEMP_CHAT } from './config.js';
import { getHordeKey, getProvider, getDiscord } from './settings.js';
import { parseRef } from './models.js';

// AI Horde : contextes plus petits que le cloud, mais on laisse de la place au prompt système
// (géré par priorités dans context.js) et une vraie longueur de réponse. prompt+reply = 4000,
// ça reste compatible avec les workers à contexte 4k. Les fournisseurs cloud ont bien plus large.
const HORDE_LIMITS = { prompt: 2500, reply: 1500 };
const CLOUD_LIMITS = { prompt: 16000, reply: 4096 };
const MODELS_TIMEOUT_MS = 20000;

let warnedTrunc = false;

// Température basse quand l'IA travaille sur du code, fichiers ou commandes
const CODE_HINT = /```|\.(js|sh|json|py|md|txt)\b|fichier|code|commande|Commande exécutée|Résultats ci-dessus/i;
function pickTemp(messages) {
  const last = [...messages].reverse().find(m => m.role === 'user');
  return CODE_HINT.test(last?.content || '') ? TEMP_CODE : TEMP_CHAT;
}

function fitToTokenBudget(messages, maxPrompt) {
  if (!messages || !messages.length) return [];
  const sys = { ...messages[0] };
  const maxSys = Math.floor(maxPrompt * 0.6 * 3.2);
  if (sys.content?.length > maxSys) {
    sys.content = sys.content.slice(0, maxSys) + '\n...[tronqué]';
    if (!warnedTrunc) {
      warnedTrunc = true;
      console.log(chalk.yellow('⚠ Prompt système tronqué : il dépasse le budget de tokens, la fin est ignorée.'));
    }
  }

  let used = Math.ceil((sys.content || '').length / 3.2);
  const kept = [];
  for (let i = messages.length - 1; i >= 1; i--) {
    const m = { ...messages[i] };
    const left = maxPrompt - used;
    if (left <= 80) break;
    const maxC = Math.floor(left * 3.2);
    if (m.content?.length > maxC) {
      const h = Math.floor(maxC / 2) - 20;
      m.content = m.content.slice(0, h) + '\n...[coupé]...\n' + m.content.slice(-h);
    }
    used += Math.ceil((m.content || '').length / 3.2);
    kept.unshift(m);
  }
  return [sys, ...kept];
}

// Extrait un message lisible d'une réponse d'erreur (JSON ou texte)
function errText(text) {
  try {
    const j = JSON.parse(text);
    const m = j?.error?.message || j?.error || j?.message;
    if (m) return typeof m === 'string' ? m : JSON.stringify(m);
  } catch {}
  return text.slice(0, 300);
}

// Requête HTTP avec délai maximum et interruption (/stop)
async function http(url, { method = 'GET', headers = {}, body, signal, timeoutMs = TIMEOUT_MS, timeoutMsg } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const r = await fetch(url, { method, headers, body, signal: ctrl.signal });
    const text = await r.text();
    if (!r.ok) {
      const e = new Error(errText(text));
      e.status = r.status;
      // Discord (entre autres) renvoie retry_after (s) dans le corps JSON ou l'en-tête Retry-After
      try { const j = JSON.parse(text); if (Number.isFinite(j?.retry_after)) e.retryAfter = j.retry_after; } catch {}
      if (!Number.isFinite(e.retryAfter)) {
        const h = Number(r.headers?.get?.('retry-after'));
        if (Number.isFinite(h)) e.retryAfter = h;
      }
      throw e;
    }
    try { return JSON.parse(text); }
    catch { throw new Error('Réponse non JSON : ' + text.slice(0, 100)); }
  } catch (e) {
    if (e.name === 'AbortError') {
      // (e.message est en lecture seule sur une DOMException : on crée une nouvelle erreur)
      const err = new Error(signal?.aborted ? 'Interrompu' : (timeoutMsg || `Timeout (${timeoutMs / 1000}s)`));
      err.interrupted = !!signal?.aborted;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// POST avec adaptation automatique : certains modèles (OpenAI récents) refusent max_tokens ou temperature
async function postRetry(url, headers, body, signal) {
  for (let i = 0; ; i++) {
    try {
      return await http(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    } catch (e) {
      if (e.status === 400 && i < 2) {
        if (/max_completion_tokens/i.test(e.message) && 'max_tokens' in body) {
          body.max_completion_tokens = body.max_tokens;
          delete body.max_tokens;
          continue;
        }
        if (/temperature/i.test(e.message) && 'temperature' in body) {
          delete body.temperature;
          continue;
        }
      }
      throw e;
    }
  }
}

// Retourne { text, finish } : la raison de fin est propre à CHAQUE appel (plus de variable
// globale partagée entre le premier plan et les agents qui tournent en parallèle).
async function openaiChat({ url, key, model, messages, limits, signal }) {
  const body = {
    model,
    messages: fitToTokenBudget(messages, limits.prompt),
    temperature: pickTemp(messages),
    max_tokens: limits.reply
  };
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  const d = await postRetry(url, headers, body, signal);
  if (d.error) {
    throw new Error(`Erreur renvoyée par l'API : ${typeof d.error === 'string' ? d.error : d.error.message || JSON.stringify(d.error)}`);
  }
  if (!d.choices?.length) throw new Error("Réponse inattendue de l'API (aucun 'choices').");
  const msg = d.choices[0].message || {};
  // Raisonnement (modèles « thinking/reasoning ») renvoyé à part du texte final…
  let reasoning = String(msg.reasoning_content || msg.reasoning || '').trim();
  let text = String(msg.content || '');
  // …ou intégré au contenu entre balises <think></think» (style Qwen/DeepSeek, courant sur AI
  // Horde) : retiré du texte pour ne jamais partir tel quel comme réponse.
  if (/<think>/i.test(text)) {
    const thinks = [];
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, (t) => { thinks.push(t.replace(/^<think>|<\/think>$/gi, '').trim()); return ''; });
    const unclosed = /<think>([\s\S]*)$/i.exec(text);
    if (unclosed) { thinks.push(unclosed[1].trim()); text = ''; }
    if (thinks.length && !reasoning) reasoning = thinks.filter(Boolean).join('\n\n');
    text = text.trim();
  }
  return { text, reasoning, finish: d.choices[0].finish_reason || null, raw: d };
}

// Claude exige : premier message "user", rôles qui alternent
function anthropicMessages(msgs) {
  const out = [];
  for (const m of msgs) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    if (!out.length && role !== 'user') continue;
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n\n' + m.content;
    else out.push({ role, content: m.content });
  }
  return out;
}

async function anthropicChat({ base, key, model, messages, limits, signal }) {
  const fitted = fitToTokenBudget(messages, limits.prompt);
  const system = fitted[0]?.role === 'system' ? fitted[0].content : '';
  const body = {
    model,
    max_tokens: limits.reply,
    temperature: pickTemp(messages),
    messages: anthropicMessages(fitted.filter(m => m.role !== 'system'))
  };
  if (system) body.system = system;
  const headers = { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  const d = await postRetry(base + '/messages', headers, body, signal);
  if (!Array.isArray(d.content)) throw new Error("Réponse inattendue de l'API (aucun 'content').");
  const text = d.content.filter(b => b.type === 'text').map(b => b.text).join('');
  const reasoning = d.content.filter(b => b.type === 'thinking').map(b => b.thinking || '').join('').trim();
  return { text, reasoning, finish: d.stop_reason === 'max_tokens' ? 'length' : (d.stop_reason || null) };
}

// ---------- Discord : les « réponses » viennent d'un salon (des humains), pas d'une IA ----------
// Le message de l'utilisateur est posté dans le salon avec un bot, puis on attend qu'un humain
// y réponde (polling REST : pas besoin de gateway ni d'intent privilégié). Requiert un bot
// invité sur le serveur avec les permissions Lire/Send Messages (https://discord.com/developers).
const DISCORD_API = 'https://discord.com/api/v10';
const DISCORD_MAX_CHARS = 2000;   // limite dure d'un message Discord
const DISCORD_MAX_REPLY = 8000;   // garde-fou si plusieurs réponses s'enchaînent
const DISCORD_POLL_MS = 3000;
let discordBotId = null;
let discordBotToken = null;
let discordGuildsCache = { at: 0, list: [] };
let discordChannelsCache = { at: 0, list: [] };

// Serveurs où le bot est membre. Cache 60 s : évite de marteler l'API quand on relance /discord.
async function discordGuilds(signal) {
  if (Date.now() - discordGuildsCache.at < 60000) return discordGuildsCache.list;
  const guilds = await discordHttp('/users/@me/guilds', { signal });
  discordGuildsCache = { at: Date.now(), list: Array.isArray(guilds) ? guilds : [] };
  return discordGuildsCache.list;
}

export const discordCfg = () => {
  const d = getDiscord();
  if (!d) throw new Error('Discord non configuré : /discord <token du bot>');
  return d;
};

async function discordHttp(path, { method = 'GET', body, signal } = {}) {
  const d = discordCfg();
  for (let attempt = 0; ; attempt++) {
    try {
      return await http(DISCORD_API + path, {
        method, signal,
        timeoutMs: 15000,
        timeoutMsg: 'Discord ne répond pas (15s)',
        headers: { Authorization: `Bot ${d.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch (e) {
      if (e.status === 429 && attempt < 2) {
        await new Promise(r => setTimeout(r, Math.min(10000, Math.max(1000, (e.retryAfter || 1.5) * 1000))));
        continue;
      }
      if (e.status === 429) throw new Error('Discord limite le rythme (429) : attends quelques secondes, puis réessaie.');
      throw e;
    }
  }
}

export async function discordMe(signal) {
  const d = discordCfg();
  if (discordBotId && discordBotToken === d.token) return discordBotId;
  const me = await discordHttp('/users/@me', { signal });
  discordBotId = me.id;
  discordBotToken = d.token;
  return me.id;
}

// Salons texte accessibles au bot : [{ id, name, guild }]. Cache 2 min.
async function discordChannels(signal) {
  if (discordChannelsCache.list.length && Date.now() - discordChannelsCache.at < 120000) return discordChannelsCache.list;
  const guilds = await discordGuilds(signal);
  const list = [];
  for (const g of guilds) {
    const chans = await discordHttp(`/guilds/${g.id}/channels`, { signal });
    for (const c of Array.isArray(chans) ? chans : []) {
      if (c.type === 0) list.push({ id: String(c.id), name: c.name, guild: g.name });
    }
  }
  discordChannelsCache = { at: Date.now(), list };
  return list;
}

// model : identifiant numérique du salon, « serveur/salon » ou « salon » (unique uniquement)
// Diagnostic : distingue « bot dans aucun serveur » de « aucun salon visible », et identifie
// l'application du token (le 1er segment du token encode l'ID de l'application) pour repérer
// les confusions entre applications (token d'une app, invitation faite depuis une autre).
export async function discordStatus(signal) {
  const me = await discordHttp('/users/@me', { signal });
  const guilds = await discordGuilds(signal);
  const chans = await discordChannels(signal);
  let appId = '';
  try { appId = Buffer.from((discordCfg().token || '').split('.')[0], 'base64').toString('utf-8').replace(/[^0-9]/g, ''); } catch {}
  return {
    botName: me.username || me.id || '?',
    botId: me.id || '',
    appId,
    guilds: Array.isArray(guilds) ? guilds.length : 0,
    guildNames: Array.isArray(guilds) ? guilds.map(g => `${g.name} (id ${g.id})`) : [],
    channels: chans.length
  };
}

// Liste brute des salons texte accessibles [{ id, name, guild }] (cache 2 min) — pour le pont.
export async function discordListChannels(signal) { return discordChannels(signal); }

// Derniers messages d'un salon (option after : seulement ceux plus récents).
export async function discordFetchMessages(channelId, { after, limit = 20, signal } = {}) {
  const q = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, limit))) });
  if (after) q.set('after', String(after));
  return discordHttp(`/channels/${channelId}/messages?${q}`, { signal });
}

// Un message précis (pour connaître le message auquel on répond).
export async function discordFetchMessage(channelId, messageId, signal) {
  try { return await discordHttp(`/channels/${channelId}/messages/${messageId}`, { signal }); }
  catch { return null; }
}

// Envoie un message dans un salon (tronqué à la limite Discord). replyTo : id du message auquel
// répondre (la réponse apparaît attachée à ce message dans Discord).
export async function discordSend(channelId, content, signal, replyTo) {
  const body = { content: String(content).slice(0, DISCORD_MAX_CHARS) };
  if (replyTo) body.message_reference = { message_id: String(replyTo) };
  return discordHttp(`/channels/${channelId}/messages`, { method: 'POST', body, signal });
}

// Indicateur « … est en train d'écrire » (expire chez Discord après ~10 s : à relancer).
export async function discordTyping(channelId, signal) {
  try { await discordHttp(`/channels/${channelId}/typing`, { method: 'POST', signal }); }
  catch (e) { if (e?.interrupted) throw e; }
}

async function discordResolveChannel(model, signal) {
  const s = String(model || '').trim().toLowerCase().replace(/^#/, '');
  if (/^\d+$/.test(s)) return { id: s, label: s };
  const list = await discordChannels(signal);
  let m = list.find(c => `${c.guild}/${c.name}`.toLowerCase() === s);
  if (!m && !s.includes('/')) {
    const byName = list.filter(c => c.name.toLowerCase() === s);
    if (byName.length === 1) m = byName[0];
    if (byName.length > 1) {
      const opts = byName.slice(0, 5).map(c => `${c.guild}/${c.name}`).join(', ');
      throw new Error(`Plusieurs salons « ${s} » : précise serveur/salon (${opts}).`);
    }
  }
  if (!m) throw new Error(`Salon introuvable : « ${model} ». /live discord pour la liste, ou utilise l'identifiant numérique du salon.`);
  return { id: m.id, label: `${m.guild}/${m.name}` };
}

function discordSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Interrompu'), { interrupted: true }));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(Object.assign(new Error('Interrompu'), { interrupted: true }));
    }, { once: true });
  });
}

// Poste le dernier message utilisateur dans le salon, puis attend une réponse d'un autre auteur.
async function discordChat({ model, messages, signal }) {
  const d = discordCfg();
  const channel = await discordResolveChannel(model, signal);
  const botId = await discordMe(signal);
  const last = [...(messages || [])].reverse().find(m => m.role === 'user');
  let content = (last?.content || '(message vide)').slice(0, DISCORD_MAX_CHARS);
  if (d.mention) content = `<@${d.mention}> ${content}`.slice(0, DISCORD_MAX_CHARS);
  const sent = await discordHttp(`/channels/${channel.id}/messages`, { method: 'POST', body: { content }, signal });
  const timeoutSec = Math.max(30, d.timeout || 300);
  console.log(chalk.hex('#5865f2')(`\u2709 Envoyé dans ${channel.label} — attente d'une réponse (max ${timeoutSec}s, /stop pour annuler)`));
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    await discordSleep(Math.min(DISCORD_POLL_MS, deadline - Date.now()), signal);
    const news = await discordHttp(`/channels/${channel.id}/messages?after=${sent.id}&limit=20`, { signal });
    const replies = (Array.isArray(news) ? news : [])
      .filter(m => m.author?.id !== botId)
      .sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? 1 : -1));
    if (replies.length) {
      return { text: replies.map(m => m.content).filter(Boolean).join('\n').slice(0, DISCORD_MAX_REPLY) || '(réponse vide)', finish: 'stop' };
    }
  }
  throw new Error(`Aucune réponse dans ${channel.label} après ${timeoutSec}s. Relance ton message ou augmente le délai : /discord timeout <secondes>.`);
}

const baseOf = (p) => p.baseUrl.replace(/\/+$/, '');
const unknownProvider = (id) => new Error(`Fournisseur inconnu : « ${id} ». /api pour la liste.`);

// ref : "nom" (AI Horde) ou "@fournisseur:nom" ; signal (optionnel) : permet à /stop d'interrompre.
// limits (optionnel) : { prompt, reply } en tokens — pour les appelants qui veulent un budget
// plus serré que le défaut (ex : le pont Discord, servi par les workers Horde gratuits).
// keyOverride (optionnel) : clé API du demandeur (pont Discord) à la place de la clé par défaut.
// Retourne { text, finish }.
export async function chat(ref, messages, signal, limits, keyOverride) {
  const { provider, model } = parseRef(ref);
  if (provider === 'horde') {
    return openaiChat({ url: API_URL, key: getHordeKey(), model, messages, limits: limits || HORDE_LIMITS, signal });
  }
  if (provider === 'discord') {
    return discordChat({ model, messages, signal });
  }
  const p = getProvider(provider);
  if (!p) throw unknownProvider(provider);
  return p.type === 'anthropic'
    ? anthropicChat({ base: baseOf(p), key: p.key, model, messages, limits: limits || CLOUD_LIMITS, signal })
    : openaiChat({ url: baseOf(p) + '/chat/completions', key: keyOverride || p.key, model, messages, limits: limits || CLOUD_LIMITS, signal });
}

// Liste les modèles d'un fournisseur (sert aussi de test de connexion)
export async function listModels(provider = 'horde') {
  const opts = { timeoutMs: MODELS_TIMEOUT_MS, timeoutMsg: `L'API ne répond pas (${MODELS_TIMEOUT_MS / 1000}s)` };
  if (provider === 'horde') {
    const d = await http(MODELS_URL, opts);
    return (d.data || []).map(m => m.id);
  }
  if (provider === 'discord') {
    const chans = await discordChannels();
    return chans.map(c => `${c.guild}/${c.name}`).sort();
  }
  const p = getProvider(provider);
  if (!p) throw unknownProvider(provider);
  const anth = p.type === 'anthropic';
  const headers = anth
    ? { 'x-api-key': p.key, 'anthropic-version': '2023-06-01' }
    : (p.key ? { Authorization: `Bearer ${p.key}` } : {});
  const d = await http(baseOf(p) + '/models' + (anth ? '?limit=1000' : ''), { ...opts, headers });
  const arr = Array.isArray(d) ? d : (d.data || d.models || []);
  return arr
    .map(m => (typeof m === 'string' ? m : (m.id || m.name || '')))
    .filter(Boolean)
    .map(id => id.replace(/^models\//, ''))
    .sort();
}

export const liveModels = () => listModels('horde');

// Modèles AI Horde VÉRIFIÉS en ligne maintenant (au moins un worker actif), triés par charge.
// Cache 60 s : sert au pont pour choisir une 2e IA réellement disponible.
let hordeOnlineCache = { at: 0, list: [] };
export async function hordeOnlineModels() {
  if (hordeOnlineCache.list.length && Date.now() - hordeOnlineCache.at < 60000) return hordeOnlineCache.list;
  const d = await http(MODELS_URL, { timeoutMs: MODELS_TIMEOUT_MS, timeoutMsg: `L'API ne répond pas (${MODELS_TIMEOUT_MS / 1000}s)` });
  const list = (d.data || [])
    .filter(m => (m.x_horde?.workers || 0) > 0)
    .sort((a, b) => (a.x_horde?.queued || 0) - (b.x_horde?.queued || 0))
    .map(m => m.id);
  hordeOnlineCache = { at: Date.now(), list };
  return list;
}
