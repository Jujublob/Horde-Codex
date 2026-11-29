#!/usr/bin/env bash
set -e

# 1. Détermine le répertoire réel du script, peu importe son nom ou d'où il est lancé
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

# 2. Le code source est soit dans ce répertoire, soit dans un sous-dossier src/
if [ -d "$SCRIPT_DIR/src" ]; then
    TARGET_DIR="$SCRIPT_DIR/src"
else
    TARGET_DIR="$SCRIPT_DIR"
fi

# 3. Installe (ou répare) la commande "horde" pour qu'elle fonctionne partout, chez tout le monde.
#    - Termux : $PREFIX/bin ; Linux/macOS : /usr/local/bin si accessible, sinon ~/.local/bin.
#    - Idempotent : ne réécrit que si la commande manque ou est cassée. Si elle pointe vers une
#      autre copie valide du programme, on ne touche à rien.
install_horde_command() {
    local bin_dir=""
    if [ -n "${PREFIX:-}" ] && [ -d "$PREFIX/bin" ] && [ -w "$PREFIX/bin" ]; then
        bin_dir="$PREFIX/bin"
    elif [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
        bin_dir="/usr/local/bin"
    else
        bin_dir="$HOME/.local/bin"
        mkdir -p "$bin_dir" 2>/dev/null || true
    fi
    local cmd="$bin_dir/horde"
    local self="$SCRIPT_DIR/launch.sh"

    # Lien symbolique cassé (ex : ancien npm link vers un dossier disparu) → on le retire.
    if [ -L "$cmd" ] && [ ! -f "$cmd" ]; then
        rm -f "$cmd" 2>/dev/null || true
    fi

    if [ -f "$cmd" ]; then
        # Déjà pointée vers ce dossier ? Rien à faire.
        if grep -qF "exec \"$self\"" "$cmd" 2>/dev/null; then
            return 0
        fi
        local old
        old="$(sed -n 's/^exec "\(.*\)" "\$@"$/\1/p' "$cmd" 2>/dev/null | head -n 1)" || true
        if [ -n "$old" ] && [ -f "$old" ]; then
            echo "[INFO] La commande 'horde' pointe déjà vers une autre copie : $old"
            echo "[INFO] Pour la faire pointer vers ce dossier : rm \"$cmd\" puis relance ./launch.sh"
            return 0
        fi
        if [ -z "$old" ]; then
            echo "[INFO] Une commande 'horde' existe déjà ($cmd) dans un autre format : je ne la modifie pas."
            return 0
        fi
        # Ancienne cible disparue → commande cassée : on la répare ci-dessous.
    fi

    if printf '#!/usr/bin/env bash\nexec "%s" "$@"\n' "$self" > "$cmd" 2>/dev/null; then
        chmod +x "$cmd" 2>/dev/null || true
        echo "[INFO] Commande 'horde' installée : $cmd"
        echo "[INFO] Tu peux maintenant lancer 'horde' depuis n'importe quel dossier."
        case ":$PATH:" in
            *":$bin_dir:"*) ;;
            *) echo "[INFO] Ajoute $bin_dir à ton PATH pour que 'horde' soit trouvée directement." ;;
        esac
    else
        echo "[INFO] Impossible d'écrire $cmd (droits ?). Tu peux toujours utiliser ./launch.sh"
    fi
}
install_horde_command || true

if [ -z "${AI_HORDE_API_KEY:-}" ]; then
    echo "[INFO] AI_HORDE_API_KEY non définie : HordeCLI démarre avec la clé anonyme (limites plus basses)."
    echo "[INFO] Astuce : utilise /apihorde ta_cle dans le programme pour la sauvegarder durablement."
fi

if [ ! -d "$TARGET_DIR" ]; then
    echo "[ERREUR] Répertoire du code introuvable dans : $TARGET_DIR"
    echo "[INFO] Vérifie que tu as extrait l'archive au bon endroit."
    exit 1
fi

cd "$TARGET_DIR"

if [ ! -d node_modules ]; then
    echo "[INFO] Première utilisation ou mise à jour : installation des dépendances..."
    if ! npm install; then
        echo "[INFO] Échec de l'installation : nouvel essai avec plus de détails (--loglevel=verbose)."
        npm install --loglevel=verbose
    fi
fi

# Lance le programme de manière transparente (remplace le processus bash)
exec node index.js
