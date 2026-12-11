HordeCLI — agent IA autonome dans Termux (anciennement Horde Codex)

INSTALLATION (Termux, Linux, macOS) :
1) git clone https://github.com/Jujublob/Horde-Codex
2) cd Horde-Codex
3) bash launch.sh
   → au premier lancement : installation automatique des dépendances (npm install)
     ET installation de la commande "horde" (dans $PREFIX/bin sur Termux, sinon
     /usr/local/bin ou ~/.local/bin).
4) Ensuite, lance simplement : horde   (depuis n'importe quel dossier)

La commande "horde" est installée/réparée automatiquement à chaque lancement de
launch.sh : si tu déplaces ou renommes le dossier, relance ./launch.sh une fois
et la commande est remise à jour. Si une commande "horde" pointe déjà vers une
autre copie valide du programme, elle n'est pas modifiée.

Alternative npm : cd src && npm install && npm link  (crée aussi la commande "horde").

Prérequis : nodejs >= 18 (sur Termux : pkg install nodejs).
Si `npm install` échoue ou semble planter sans message clair, réessaie avec :
  npm install --loglevel=verbose
pour voir le détail de l'erreur.

RECHERCHE WEB :
- Par défaut, l'IA cherche sur le web avec ddgr (DuckDuckGo en ligne de commande), installé
  séparément sur l'appareil (pas via pkg install ; voir la documentation de ddgr pour ton cas).
  Aucune clé API n'est nécessaire.
- Un ancien mécanisme optionnel existe aussi, via une clé API (tavily.com) : /apisearch ta_clé
  dans le programme. Sans ddgr ni clé, l'IA te le signale simplement, le reste fonctionne normalement.

CLÉ AI HORDE (optionnelle) :
- Par défaut, HordeCLI utilise une clé anonyme (limites plus basses, modèles parfois saturés).
- Pour utiliser ta propre clé, inscris-toi sur aihorde.net puis, dans le programme :
  /apihorde ta_clé
  Elle est enregistrée dans ~/.horde_settings.json (hors du dossier du programme) et survit
  aux mises à jour.

AUTRES IA (Gemini, ChatGPT, Claude, OpenRouter, Groq...) :
- /api add pour ajouter une clé via un menu guidé, ou /api add <id> <clé> en une ligne.
- Si l'une de ces API (ou AI Horde) ne répond plus (quota, panne), le programme te propose de
  basculer vers une autre de celles que tu as configurées.

DISCORD (des humains répondent au lieu d'une IA) :
- Un « modèle » peut être un salon Discord : ton message y est posté et la réponse qui revient
  est celle d'un humain. Aucune IA, aucune dépendance nouvelle (API REST Discord uniquement).
- 1) Sur discord.com/developers/applications : New Application → onglet Bot → Reset Token →
  copie le token. 2) Invite le bot sur ton serveur : onglet OAuth2 → URL Generator, coche le
  scope « bot » et les permissions « Send Messages » + « Read Message History », ouvre l'URL
  générée et choisis le serveur. 3) Dans le programme : /discord <token>
- Choisis un salon : /live discord (liste) puis /use discord <serveur/salon> — ou
  /use discord <id du salon> (clic droit sur le salon → Copier l'identifiant, mode développeur).
- Le programme attend une réponse jusqu'à 300 s (réglable : /discord timeout <secondes>) ;
  /stop interrompt l'attente. /discord affiche l'état, /discord off déconnecte.
- Le token est enregistré dans ~/.horde_settings.json (hors du dossier du programme) et survit
  aux mises à jour. Ça marche aussi pour les agents : /agent new @discord:serveur/salon safe "..."

CONVERSATIONS ET MÉMOIRE :
- Chaque conversation a sa propre mémoire, plus une mémoire globale partagée entre toutes.
- /resume pour voir et reprendre une autre conversation, /new pour en ouvrir une nouvelle.
- Tout est stocké hors du dossier du programme (~/.horde-cli-memoire/, ~/.horde_settings.json) :
  une mise à jour du code (git pull, copie de fichiers) ne touche jamais ces données.

Tape /help une fois dans le programme pour la liste complète des commandes.
