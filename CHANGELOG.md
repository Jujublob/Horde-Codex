# Journal des modifications — HordeCLI (anciennement Horde Codex)



## 1.13.8 — Pont : fini les « réponse vide » dues au raisonnement trop long
- **Plus de budget de réponse sur Horde** : la limite du pont passe de 384 à **720 tokens** — vérifié en réel, AI Horde accepte jusqu'à ~752 tokens sans kudos (768 = erreur). Le raisonnement + la réponse tiennent maintenant dans le budget, la génération n'est plus coupée en plein « think ».
- **Raisonnement long ≠ panne** : si le modèle dépense tout son budget sans répondre (`finish=length`), il n'est plus mis de côté (blacklist) ni compté comme erreur — le message est **relancé sur le même modèle** (2 relances). En dernier recours, le raisonnement déjà généré est envoyé seul en sous-texte `-#` (autant ne pas le perdre) — plus jamais « (réponse vide) » ni ⚠ pour ça.
- **Raisonnement complet affiché** : plus de plafond à 900 caractères sur le sous-texte `-#` — le raisonnement intégral est affiché (découpé en plusieurs messages si besoin).
- **Répondre à un message = réponse seule** : quand on répond à un message qui contient du raisonnement en `-#`, l'IA reçoit le contexte **sans** les lignes de sous-texte — elle voit la réponse, pas le raisonnement.

## 1.13.7 — Pont : le raisonnement en vrai petit texte gris, jamais envoyé seul
- **Raisonnement caché dans le contenu repéré** (`api.js`) : beaucoup de modèles Horde (style Qwen/DeepSeek, ex : MeroMero) écrivent leur raisonnement dans la réponse entre balises `<think>…</think>` — il est maintenant retiré du texte et affiché comme le reste, en **sous-texte `-#`** (petit gris) après la réponse, dans le MÊME message. Fini le raisonnement en texte brut.
- **Le raisonnement n'est plus envoyé seul** : si le modèle a brûlé tout son budget de tokens à réfléchir (`<think>` coupé par max_tokens, aucune réponse), le pont ne l'envoie PAS comme réponse — c'est traité comme un échec : modèle mis de côté 10 min, nouvelle tentative automatique avec un autre modèle disponible.

## 1.13.6 — Pont : 2e IA vérifiée en ligne, fini la répétition des erreurs
- **2e IA vérifiée EN LIGNE avant envoi** (`api.js`, `pont.js`) : nouvelle fonction `hordeOnlineModels()` qui interroge le catalogue AI Horde et ne garde que les modèles avec au moins un worker actif (workers > 0), triés par charge (le moins de files d'attente d'abord), avec cache de 60 s.
- **Choix du modèle repensé** : le 1er message part sur le modèle courant (/use) ; s'il est occupé, on tente le 2e modèle (/pont2) ; sinon on prend automatiquement un modèle Horde **vérifié en ligne actuellement**, le moins chargé. Jamais un modèle hors ligne.
- **Anti-répétition d'erreurs** : un modèle qui échoue (worker disparu, erreur API…) est mis de côté **10 minutes** (blacklist). Le message est automatiquement **relancé sur un autre modèle disponible** (2 essais max) — l'erreur n'est envoyée sur Discord qu'en tout dernier recours, plus de spam « ⚠ no online worker ».

## 1.13.5 — Pont : le raisonnement de l'IA affiché en petit texte gris
- Si le modèle fournit son raisonnement (`reasoning_content` chez Pollinations/Horde, blocs « thinking » chez Claude, peu importe le fournisseur), il est ajouté au message Discord en **sous-texte** : chaque ligne précédée de `-# ` (le petit texte gris de Discord). Le texte principal de la réponse reste en normal.
- Raisonnement plafonné à 900 chars, et jamais stocké dans la mémoire du salon (économie de tokens pour les réponses suivantes).
- `chat()` retourne `reasoning` séparément du texte pour tous les fournisseurs (api.js).

## 1.13.4 — Pont : réponses et débogage visibles dans le terminal
- **Chaque réponse de l'IA est affichée dans le terminal** (tronquée à 300 chars) avec le salon, le modèle et la taille du prompt — plus de boîte noire sur le pont.
- **Réponse vide = débogage complet** : si l'API renvoie du vide, le terminal affiche le finish_reason, le JSON brut de la réponse (1200 chars), le modèle, les limites et la taille du prompt — la cause est lisible directement.
- **Filet anti-réponse-vide** : si `content` est vide mais que le modèle met son texte dans `reasoning_content` (modèles « reasoning » de Pollinations), ce texte est utilisé.
- `chat()`/`openaiChat` renvoient désormais la réponse brute (`raw`) en plus du texte.

## 1.13.3 — Pont : la réponse est un REPLY au message déclencheur
- Quand quelqu'un écrit « blobot » (ou ping, ou répond à son message), la réponse de l'IA part en **réponse Discord attachée à ce message** (message_reference) — on voit clairement à quel message Blobot répond. Les suites d'une réponse longue partent en messages normaux à la suite.
- `discordSend()` accepte un paramètre `replyTo` (api.js).

## 1.13.2 — Pont : réponses conscientes, autres bots vus, clé API par utilisateur
- **Réponses à ses messages comprises** : si quelqu'un RÉPOND à un message de Blobot (même sans écrire « blobot » ni le pinger), le bot répond — et il ajoute au prompt le message cité (« [en réponse au message de X : « … »] »), donc il sait de quoi on parle.
- **Les messages des autres bots sont vus** : ils nourrissent la mémoire du salon (contexte des réponses suivantes). Pour éviter les boucles infinies, un autre bot ne déclenche une réponse que s'il écrit « blobot » ou pinge Blobot explicitement.
- **Clé API par utilisateur : « blobot clé <ta clé> »** dans le salon enregistre ta clé API (ex : Pollinations) — stockée dans ~/.horde_settings.json (chmod 600), jamais renvoyée en clair (masquée ••••xxxx) et jamais transmise à l'IA. Tes réponses utilisent TA clé au lieu du niveau anonyme partagé (fini l'attente 45 s quand tu as ta clé). « blobot clé » seul = état, « blobot clé off » = retirer.
- `chat()` accepte une clé par appel (api.js) : la clé du demandeur remplace la clé par défaut du fournisseur.

## 1.13.1 — Pont : fini les erreurs « kudos » sur les workers Horde gratuits
- **Limites serrées pour le pont sur les modèles Horde** (`pont.js`, `api.js`) : `chat()` accepte des limites par appel ; le pont demande réponse ≤ 384 tokens et prompt ≤ 480 tokens pour Horde — sous le seuil des 512 tokens servis sans kudos. Plus d'erreur « The workers eligible… serve up to 512 tokens without kudos ».
- **Prompt système du pont raccourci** : « Tu es Blobot, un bot Discord. Réponds en français, court et naturel, comme une personne. Pas d'outils ni de terminal. » (~25 tokens au lieu de ~90).
- **Mémoire dynamique en tokens** : plus de nombre fixe de messages — le budget de tokens restant est rempli avec les messages Discord les plus RÉCENTS (du plus récent au plus ancien) ; les messages trop longs ou trop vieux sont évincés automatiquement. Avec de courts messages, la mémoire de 5 s'applique ; avec de longs, seulement ceux qui tiennent.

## 1.13.0 — Pont Discord : Blobot répond aux humains des salons « ai »
- **`/pont`** (`pont.js`, nouveau) : le bot écoute en continu TOUS les salons texte nommés « ai » (peu importe le serveur, re-scan chaque minute). Un humain qui écrit « blobot » (ou @Blobot) dedans reçoit une réponse d'IA générée via le modèle courant — sans toucher à la conversation du terminal.
- **Prompt dédié léger** (`PONT_PROMPT`) : sur Discord, Blobot discute comme une personne — aucune explication terminal/fichiers/agents, ce n'est pas le même contexte que la CLI.
- **2 IA en parallèle, deux modèles différents** : le 1er message utilise le modèle courant (/use), le 2e simultané utilise automatiquement un modèle différent — `/pont 2 <n°|fournisseur modèle>` le fixe (défaut : un autre favori). Les demandes en plus patientent en file.
- **« en train d'écrire »** : l'indicateur d'écriture Discord est envoyé (et renouvelé toutes les 8 s) pendant que l'IA prépare sa réponse.
- **Mémoire de 5 messages** : chaque salon garde les 5 derniers messages (demandes + réponses) qui servent de contexte à la réponse suivante — Blobot suit la conversation. Remise à zéro au `/pont off`.
- Les messages du bot lui-même et ceux sans « blobot » sont ignorés ; pas de rattrapage d'historique au démarrage ; `/pont` affiche l'état, `/pont off` arrête.
- **Agents : limite d'API gérée automatiquement** (`agent.js`) : un agent qui tombe sur 402/429 (ex : Pollinations 1 réponse/45 s) attend avec un compte à rebours puis réessaie (5 essais max) au lieu de se mettre en pause — deux agents Pollinations lancés ensemble ne meurent plus.
- **Agents : noms de modèles résolus** : `/agent new openai-fast auto ...` (nom sans @ ni /) est résolu vers le modèle courant ou un modèle déjà listé (/live) — fini les agents « openai-fast » envoyés par erreur à AI Horde.

## 1.12.1 — L'IA voit les modèles de toutes les plateformes, comme un humain
- **Commandes de lecture exécutables par l'IA** (`agent.js`) : l'IA peut lancer `/live [fournisseur] [mots]`, `/fav` et `/api` sur sa propre ligne, exactement comme l'utilisateur. Elle voit la même sortie à l'écran, et le résultat (réfs de modèles EXACTES, favoris, fournisseurs configurés) lui revient au message suivant — elle n'a plus jamais à deviner un nom de modèle pour lancer un agent. Lecture seule : `/fav add|del`, `/use` et les modifications restent réservées à l'humain.
- **Prompt allégé** (`context.js`, `config.js`) : la liste statique des modèles favoris injectée dans le prompt système est supprimée — remplacée par la capacité ci-dessus (une seule ligne dans AGENTS_PROMPT). Le prompt redevient léger, et la liste des modèles est toujours à jour au moment où l'IA en a besoin.
- Si l'IA écrit la commande dans un bloc bash par erreur, elle est redirigée (jamais exécutée comme shell).

## 1.12.0 — Discord : des humains répondent au lieu d'une IA
- **Nouveau fournisseur Discord** (`api.js`, `settings.js`) : après `/discord <token du bot>`, un « modèle » peut être un salon Discord. Le message de l'utilisateur est posté dans le salon choisi et la réponse qui arrive est celle d'un humain (ou de quiconque y écrit) — plus d'IA du tout si on le souhaite. Fonctionne partout où un modèle est attendu : conversation principale, `/use`, favoris, agents (`/agent new @discord:Mon\ Serveur/general ...`).
- **Aucune dépendance nouvelle** : envoi + attente en pur REST Discord (API v10), polling léger toutes les 3 s. Pas de gateway, pas d'intent privilégié, pas de discord.js. Le bot doit juste être invité au serveur avec les permissions Lire les messages + Envoyer des messages.
- **Résolution de salon souple** : `/use discord <id du salon>`, `/use discord Mon Serveur/general` ou `/use discord general` (si le nom est unique). `/live discord` liste les salons accessibles au bot (cache 2 min). Ambiguïté signalée avec les options possibles.
- **`/discord`** : état de la connexion ; **`/discord timeout <sec>`** règle le délai max d'attente d'une réponse (défaut 300 s, min 30) ; **`/discord off`** retire le token. `/stop` interrompt l'attente comme pour une IA. Le token est stocké dans `~/.horde_settings.json` (chmod 600), jamais dans le dossier du programme.
- Messages tronqués à la limite Discord (2000 caractères, `/file` adapté) ; les messages du bot lui-même sont ignorés ; plusieurs réponses successives sont concaténées dans l'ordre.
- **README** : nouvelle section « DISCORD » avec le pas-à-pas du portail développeur.

## 1.11.0 — La commande `horde` s'installe toute seule, chez tout le monde
- **`launch.sh` installe automatiquement la commande `horde`** au premier lancement (et la répare si elle casse) : dans `$PREFIX/bin` sur Termux, sinon `/usr/local/bin` (si accessible) ou `~/.local/bin`. Après un `git clone` + `bash launch.sh`, on peut lancer `horde` depuis n'importe quel dossier — plus besoin de créer un raccourci à la main.
- Installation **idempotente et polie** : si la commande pointe déjà vers ce dossier, rien n'est réécrit ; si elle pointe vers une autre copie valide du programme, elle n'est pas modifiée (message d'info) ; si sa cible a disparu (dossier déplacé/supprimé), elle est réparée. Si le dossier d'installation n'est pas dans le PATH, un message l'indique.
- **`package.json` : champ `bin`** (`horde` → `index.js`) — `npm link` ou `npm install -g` crée aussi la commande pour ceux qui préfèrent la voie npm. Version alignée sur le changelog (1.11.0).
- **README** : section INSTALLATION complète (clone → launch.sh → horde), prérequis nodejs, alternative npm link.

## 1.10.2 — Fin des troncatures importantes, réponses plus longues, numéros jamais réutilisés
- **Prompt système assemblé par priorité** (`context.js`) : les instructions passent en premier (jamais coupées), puis les mémoires (plafonnées selon la place restante), puis les listings de dossiers et la date (réduits en premier si ça déborde). Avant, c'était la FIN du prompt (des infos potentiellement importantes) qui sautait quand le budget Horde était dépassé. Le message « ⚠ Prompt système tronqué » ne devrait plus apparaître dans le usage courant.
- **Limite de réponse AI Horde relevée** (`api.js`) : 650 → 1500 tokens (et budget prompt 2200 → 2500 ; total 4000, compatible workers à contexte 4k). Les longues réponses (ex : un grand bloc de texte) ne sont plus coupées artificiellement. Si un worker plafonne quand même, la reprise automatique existante continue la réponse.
- **Numéros de conversation jamais réutilisés** (`convos.js`) : compteur persistant (`counter.json`). Avant, supprimer la conversation la plus haute libérait son numéro, qui était réattribué (ex : /delconv 4 puis nouvelle #4). Maintenant /delconv 4 puis nouvelle → #5.

## 1.10.1 — Correctifs issus d'un test réel (modèle Horde qui délègue)
- **Rendu markdown** : le bloc ```agent ne provoque plus « Could not find the language » (déjà corrigé dans ui.js 1.10.0 — pense à l'appliquer).
- **Référence de modèle clarifiée dans le prompt** : un nom sans @ est un modèle AI Horde ; pour le cloud il faut @fournisseur:modèle (ex : @openai:gpt-4o). Dans le doute, omettre le modèle (modèle actuel). Fini le « gpt-4o » envoyé à Horde qui échoue.
- **Directives /agents et /agent ... mises par erreur dans un bloc bash** : elles sont désormais redirigées vers le contrôle d'agents au lieu d'être exécutées comme commande shell (plus de « Exécuter ? » pour /agents).
- **Anti-hallucination renforcé** : le prompt interdit d'affirmer qu'un agent a réussi ou qu'un fichier existe sans vérification (/agents, /agent show, ls/cat). « Un agent lancé n'est PAS un agent terminé. »
- **Résultat réel des agents renvoyé à l'IA principale** : quand un agent se termine ou tombe en pause/erreur, son état réel est transmis au superviseur (s'il tourne) sinon à la conversation principale — l'IA ne peut plus croire à tort que la tâche a réussi.
- **Troncature du prompt agent sur Horde** : le RÔLE, le STYLE et la supervision sont placés EN TÊTE du prompt système de l'agent (ils survivent à la troncature du budget de tokens) ; la mémoire partagée est remontée juste après le prompt de base.

## 1.10.0 — Aide agents, API par appel, /agent show, contrôle d'autonomie par le superviseur
- **`/help` : nouvelle section « Agents »** listant toutes les commandes (new, agents, watch, show, stop, resume, msg, supervise, auto, valid, allow, deny, user, clear-shared). Le bandeau affiche aussi une ligne « Agents : N actif(s) » quand des agents tournent.
- **`api.js` : `chat()` retourne `{ text, finish }`** — la raison de fin est propre à chaque appel. Suppression de la variable globale `getFinishReason()` qui se mélangeait entre le premier plan et les agents parallèles.
- **`/agent show <n°>`** : voir les derniers échanges d'un agent sans l'arrêter (aussi disponible pour le superviseur via directive, qui reçoit un extrait lisible).
- **Contrôle de l'autonomie des agents par le superviseur** :
  - `/agent auto <n°>` : accorde 10 étapes autonomes puis pause automatique (renouvelable). Le superviseur est prévenu quand l'agent s'arrête.
  - `/agent valid <n°>` : chaque action de l'agent est soumise au superviseur, qui répond `/agent allow <n°>` ou `/agent deny <n°>`.
  - `/agent user <n°>` : rendre le contrôle à l'utilisateur.
  - Ces commandes sont réservées au superviseur (ou à l'utilisateur / l'IA principale) ; un agent de tâche ne peut pas se les accorder à lui-même ni les accorder aux autres.
  - Les garde-fous durs (commande dangereuse, fichier de clés API, `# CONFIRM`, raccourcissement suspect) restent TOUJOURS soumis à l'utilisateur, jamais au superviseur.
  - Si le superviseur n'est pas actif, une action en mode validation retombe sur une validation utilisateur.
- Le régime de supervision (auto / validation) et les étapes restantes sont sauvegardés avec l'agent et restaurés via `/resume`.
- Les blocs ```agent sont désormais neutralisés dans le rendu markdown (comme file:/append:/search).

## 1.9.1 — Correctif de syntaxe, l'IA lance elle-même des agents, fiabilité du multi-agents
- **Correctif bloquant** : apostrophe droite introduite par erreur dans `index.js` (`d'espace` au lieu de `d’espace`) → `SyntaxError` au démarrage. Corrigé (2 occurrences). Tout le nouveau code a été validé syntaxiquement avec un moteur JavaScript réel avant livraison.
- **L'IA sait maintenant qu'elle peut lancer des agents** : nouveau `AGENTS_PROMPT` (config.js) injecté dans le prompt système de la conversation principale ET des agents (sauf mode assistant). Convention unique : bloc ```agent:<modèle> <auto|safe> pour déléguer, lignes /agents, /agent stop|resume|msg|new pour piloter.
- **Ces demandes sont réellement exécutées** : `processAgentControl` parse les réponses de n'importe quelle IA (principale, superviseur, agent) et exécute les délégations/commandes ; les états et résultats sont renvoyés au modèle au message suivant.
- **Les agents ne travaillent plus à l'aveugle** : les résultats de leurs commandes/écritures sont réinjectés dans leur conversation.
- **Vrais bugs corrigés dans la boucle des agents** : prompt système réellement injecté à chaque étape ; message initial `user` avec la tâche (compatible Claude) ; détection de fin uniquement quand TERMINÉ est la dernière ligne ; une seule boucle par agent ; appel API interruptible par /agent stop.
- **Sécurité en arrière-plan alignée sur le premier plan** : commandes dangereuses, fichier de clés API, # CONFIRM, raccourcissement suspect → mise en pause avec action en attente. `/agent resume <n°>` vaut validation ; `/agent stop <n°>` annule.
- **Dossier figé par agent** : un `/cd` du premier plan ne déplace plus les agents en cours.
- **Persistance par conversation corrigée** : chaque conversation sauvegarde SES agents dans son propre `agents.json` ; `/resume` et le lancement restaurent le groupe d'agents (en pause). Supprimer une conversation supprime ses agents.
- **/stop ne touche que le premier plan** : les agents continuent ; chacun s'arrête avec `/agent stop <n°>`.
- **Commandes agents disponibles même quand l'IA travaille** : /agents, /agents watch, /agent ..., /supervise passent pendant que le premier plan est occupé.
- **/agents watch corrigé** : bascule marche/arrêt, s'arrête quand plus aucun agent n'est actif, Ctrl+C quitte la surveillance sans quitter le programme.
- **Garde-fou anti-récursion** : profondeur de délégation limitée à 4 (pas de limite sur le nombre d'agents en parallèle).

## 1.9.0 — Superviseur IA, persistance des agents, suppression du timeout
- **Suppression du timeout de 120 secondes** dans `run()` (exec.js) : les commandes longues tournent autant que nécessaire ; interruption via /stop ou Ctrl+C.
- **Superviseur IA** : `/supervise <modèle> "<tâche>"` lance une IA qui découpe, délègue, vérifie et recadre des agents, en respectant la mémoire globale de l'utilisateur.
- **Persistance des agents** dans la conversation ; restauration via `/resume` (en pause).
- **`/agents watch`** : tableau de bord rafraîchi toutes les 2 secondes.
- **`/agent msg <n°> "<message>"`** : parler à un agent ; **`/agent clear-shared`** : vider la mémoire partagée.

## 1.8.0 — Système multi-agents et correction critique
- **Correction critique de `launch.sh`** : suppression des chemins codés en dur ; détection automatique du dossier du script et de `src/`.
- **Système multi-agents autonome** : plusieurs agents en tâche de fond, chacun avec son modèle ; exécution asynchrone non bloquante ; mémoire partagée (`~/.horde-cli-memoire/agents_shared.json`) ; sorties minimalistes (une phrase + l'action).
- **Commandes** : `/agent new`, `/agents`, `/agent stop`, `/agent resume`.

## 1.7.0 — Recherche sans clé, fiabilité, mode assistant, renommage
- Projet renommé **HordeCLI** (bandeau, `package.json`).
- Recherche web sans clé API : l'IA lance `ddgr --json ta requête` dans un bloc bash (corrigé automatiquement si le modèle oublie `--json`, ajouté à la liste des commandes sans confirmation). L'ancien mécanisme par clé (Tavily, `/apisearch`) reste disponible mais n'est plus mis en avant dans le prompt.
- Prompt : instruction de ne mettre que le contenu du fichier dans un bloc `file:`/`append:` (jamais de titre ni de commentaire) ; mémoire décrite comme un contexte de fond (pas une tâche à reprendre automatiquement) et consigne de n'y noter que des objectifs durables, pas des détails techniques éphémères (URL, port...) ; ligne anti-hallucination ("ne décris jamais une action que tu n'as pas faite").
- `/clear` propose maintenant de vider aussi `~/.ia_memory.json`, pour repartir d'une mémoire propre.
- Nouvelle commande `/assistant` : bascule en mode "juste parler et chercher" (comme une appli de chat classique), sans aucun accès au système — seul `ddgr` reste autorisé.
- Anti-boucle : une commande de lecture déjà exécutée dans la même suite d'étapes n'est plus relancée (évite de re-vérifier indéfiniment les mêmes fichiers).
- Vérification automatique après chaque écriture de fichier (`node --check`, `python -m py_compile`, `bash -n`, JSON) : l'IA est informée si le fichier qu'elle vient d'écrire a un problème.
- Confirmation exigée (même en mode auto) quand un `file:` remplacerait un fichier existant par un contenu nettement plus court (signe probable d'erreur).
- Sauvegardes en rotation (jusqu'à 3 : `.bak`, `.bak.2`, `.bak.3`) au lieu d'une seule écrasée à chaque fois.
- Correction d'affichage : les blocs `file:`/`append:`/`search` ne faisaient plus planter le rendu de la réponse.
- Avertissement si le failover bascule vers un modèle plus petit (moins de 20B).

## 1.6.0 — Ajustements multi-fournisseurs
- Correction : une écriture de fichier qui échoue (`file:`) ne bloque plus le programme, l'IA en est informée.
- Nombre d'étapes automatiques réduit (6 au lieu de 12) pour les fournisseurs autres qu'AI Horde.
- Avertissement (une fois par session) à la première utilisation d'un fournisseur payant.
- Nouvelle tentative automatique (une fois, après 1s) sur une erreur temporaire (429/5xx) des fournisseurs autres que Horde.
- Budget de tokens et taille de fichier (`/file`) adaptés à chaque fournisseur (Horde reste volontairement petit).
- Prompt système différent pour Horde et pour les autres fournisseurs (plus léger).
- Dernier modèle utilisé mémorisé par fournisseur (`/use <fournisseur>` sans nom de modèle).
- Icônes et couleurs par fournisseur/modèle (Gemini, Claude, ChatGPT/Qwen, Horde, personnalisé).

## 1.5.0 — Multi-fournisseurs IA
- `settings.js` : stockage des fournisseurs (Gemini, ChatGPT, Claude, OpenRouter, Groq, Mistral, DeepSeek, Together, ou personnalisé).
- `models.js` : références de modèles `@fournisseur:nom`.
- Commandes `/api`, `/api add`, `/api del`, `/api test`, `/live <fournisseur> [mots]`, `/use <fournisseur> <modèle>`.

## 1.4.0 — Clés API persistantes
- `/apihorde` et `/apisearch` : clés stockées dans `~/.horde_settings.json`, hors du dossier du programme (survivent aux mises à jour).
- Le fichier des clés est protégé : validation toujours obligatoire avant lecture/écriture par l'IA.

## 1.3.0 — Contrôle et confort
- `/stop` et Ctrl+C (double) pour interrompre l'IA à tout moment, y compris en mode auto.
- `/fav` : favoris illimités (add/del/reset), remplace l'ancienne liste figée `/1`-`/4`.
- `/file <chemin> [n°]` : envoi d'un gros fichier par parties.
- Nouveau visuel (bandeau, spinner, `/help` par sections).

## 1.2.0 — Fiabilité de l'API
- Blocs ```append:chemin``` pour écrire un fichier en plusieurs réponses.
- Détection d'une réponse coupée par la limite de tokens, avec consigne de reprise.
- Température variable (basse pour le code, plus haute pour la conversation).
- Timeout sur la liste des modèles, messages d'erreur plus clairs.

## 1.1.0 — Recherche web
- Blocs ```search requête``` : l'IA lance une recherche de sa propre initiative, sans confirmation.
- Correctifs : plus de recherche automatique par mots-clés, plus de doublon de résultats après un changement de modèle.

## 1.0.0 — Version de départ
- Agent terminal autonome via AI Horde, actions `bash`/`file:`, mémoire `~/.ia_memory.json`, favoris fixes, sauvegarde de session.
