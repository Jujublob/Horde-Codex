import fs from 'fs';
import os from 'os';
import { SYSTEM_PROMPT, SYSTEM_PROMPT_CLOUD, SEARCH_PROMPT, SIMPLE_PROMPT, AGENTS_PROMPT, FAVORITES } from './config.js';
import { getSearchKey, getFavorites } from './settings.js';
import { globalMemoryPath, memoryPath, sharedMemoryPath } from './convos.js';

// Conversation active (fixée au lancement / après /resume ou /new) : c'est elle qui détermine
// quel fichier de mémoire est lu et demandé à l'IA. La mémoire globale (~/.horde-cli-memoire/global.json)
// est toujours injectée en plus. Les deux vivent hors du dossier du programme.
let currentConvId = null;
export function setActiveConversation(id) { currentConvId = id; }
export function activeConversationId() { return currentConvId; }

// Budget (en caractères) du prompt système, calé sous le plafond de fitToTokenBudget (api.js)
// pour ne JAMAIS être tronqué en fin. On assemble par PRIORITÉ : instructions d'abord (jamais
// coupées), puis mémoires (plafonnées selon la place), puis listings/date (réduits en premier).
const SYS_BUDGET_HORDE = 4200;
const SYS_BUDGET_CLOUD = 28000;

function listDir(p, max) {
  try { return fs.readdirSync(p).slice(0, max).join(', '); } catch { return ''; }
}

// provider : 'horde' (par défaut) ou l'id d'un autre fournisseur (gemini, openai, claude...)
// simple : true = mode "assistant" (juste parler + chercher, aucun accès au système, voir /assistant)
// isAgent : true = agent en tâche de fond (mémoire partagée des agents injectée en plus)
export function buildSystem(provider = 'horde', simple = false, isAgent = false) {
  if (simple) return SIMPLE_PROMPT;
  const isHorde = provider === 'horde';
  const budget = isHorde ? SYS_BUDGET_HORDE : SYS_BUDGET_CLOUD;

  // 1) Instructions de base : priorité maximale, jamais coupées.
  const base = (isHorde ? SYSTEM_PROMPT : SYSTEM_PROMPT_CLOUD) + '\n' + AGENTS_PROMPT;
  const search = (isHorde && getSearchKey()) ? '\n' + SEARCH_PROMPT : '';
  const core = base + search;

  // 2) Contexte essentiel (dossier + accès) : priorité haute, jamais coupé.
  const cwd = process.cwd();
  const essential = `Dossier courant : ${cwd}\n` +
    "ACCES : tu peux lire et modifier TOUS les fichiers de l'utilisateur, pas seulement le dossier courant. Utilise des chemins absolus. Home : " + os.homedir() + ". Pour explorer, lance ls ~ ou find ~ -maxdepth 2, ne te limite jamais au dossier courant.\n" +
    "Réfs EXACTES de modèles Horde valides (à utiliser telles quelles pour les agents, ne jamais en inventer) : " + getFavorites(FAVORITES).join(' ; ');

  // 3) Mémoires : priorité moyenne. On leur alloue l'espace restant après core+essentiel, en
  //    réservant une marge pour les listings et la date. Chaque mémoire est plafonnée.
  const reserve = 700;
  const memSlots = isAgent ? 3 : 2;
  let memCap = Math.floor((budget - core.length - essential.length - reserve) / memSlots);
  memCap = Math.max(200, Math.min(memCap, 3000));
  const globMem = readMemoryRaw(globalMemoryPath(), memCap);
  const convMem = currentConvId != null ? readMemoryRaw(memoryPath(currentConvId), memCap) : '';
  const sharedMem = isAgent ? readMemoryRaw(sharedMemoryPath(), memCap) : '';

  const globLine = `Mémoire globale (${globalMemoryPath()}) : ${globMem || '(vide)'}`;
  const convLine = currentConvId != null
    ? `Conversation n°${currentConvId} — mémoire de cette conversation (${memoryPath(currentConvId)}) : ${convMem || '(vide)'}`
    : '';
  const agentLine = isAgent
    ? `MÉMOIRE PARTAGÉE DES AUTRES AGENTS (à consulter pour éviter les conflits et les doublons) :\n${sharedMem || '(vide)'}`
    : '';

  // Assemblage prioritaire : instructions, essentiel, mémoire partagée (tôt pour les agents),
  // mémoire globale, mémoire de conversation.
  const parts = [core, essential];
  if (isAgent && agentLine) parts.push(agentLine);
  parts.push(globLine);
  if (convLine) parts.push(convLine);

  // 4) Listings + date : priorité BASSE. On ne les ajoute que s'ils tiennent dans la place
  //    restante ; sinon on réduit le nombre de caractères des listings (jamais les instructions).
  const used = parts.join('\n').length;
  let room = budget - used - 40;
  const dateLine = `Date : ${new Date().toLocaleString('fr-FR')}`;
  room -= dateLine.length + 1;
  if (room > 40) {
    let homeLine = `Contenu du home : ${listDir(os.homedir(), 40)}`;
    let lsLine = `Contenu : ${listDir(cwd, 40)}`;
    const totalList = homeLine.length + lsLine.length + 2;
    if (totalList > room) {
      const each = Math.max(0, Math.floor((room - 30) / 2));
      homeLine = homeLine.slice(0, each);
      lsLine = lsLine.slice(0, each);
    }
    if (homeLine.length > 18) parts.push(homeLine);
    if (lsLine.length > 12) parts.push(lsLine);
  }
  parts.push(dateLine);
  return parts.filter(Boolean).join('\n');
}

// Lecture directe d'un fichier JSON tronqué (évite une dépendance vers convos.js dans ce sens-là)
function readMemoryRaw(p, maxChars = 3000) {
  try { return fs.readFileSync(p, 'utf-8').slice(0, maxChars); } catch { return ''; }
}
