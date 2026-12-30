/* =====================================================================
   CadetLink — script.js
   1. Configuration
   2. Noyau pur (identités, mélange, algorithme de binômage, démos, avatars)
   3. Moteur audio (Web Audio, aucun fichier externe)
   4. Application (état, rendu DOM, séquence de suspense, événements)

   Règle de durée : SUSPENSE_DURATION_MS est le temps écoulé entre le clic
   (« Générer » ou « Binôme suivant ») et l’instant exact où le binôme est
   révélé, ajouté à l’historique et accompagné du son de révélation.
   Aucun délai supplémentaire n’est ajouté après la révélation.
   ===================================================================== */
(function (global) {
    'use strict';

    /* ------------------------------------------------------------------
       1. CONFIGURATION
       ------------------------------------------------------------------ */

    // Durée du suspense par binôme, en millisecondes (modifiable ici).
    const SUSPENSE_DURATION_MS = 20000;

    const CONFIG = {
        shuffleIntervalFastMs: 220,       // rythme de défilement au début
        shuffleIntervalSlowMs: 950,       // rythme de défilement à la fin (ralentissement)
        reducedMotionIntervalMs: 1200,    // rythme si prefers-reduced-motion
        messageIntervalMs: 2600,          // changement du message de suspense
        riserSeconds: 4,                  // montée sonore avant la révélation
        masterVolume: 0.5,
        maxPhotoBytes: 3 * 1024 * 1024,
        maxNameLength: 60,
        soundStorageKey: 'cadetlink.son',
        defaultStrategy: 'unique'
    };

    const STRATEGIES = Object.freeze({ UNIQUE: 'unique', BALANCED: 'equilibre' });
    const PHASES = Object.freeze({ READY: 'ready', SUSPENSE: 'suspense', REVEALED: 'revealed', DONE: 'done' });

    const SUSPENSE_STAGES = [
        { until: 0.25, messages: ['🎲 Tirage en cours...', '🔀 Mélange des profils...', '📚 Parcours des promotions...'] },
        { until: 0.55, messages: ['✨ Les cartes sont distribuées...', '🔎 Recherche du duo...', '💫 Les liens se tissent...'] },
        { until: 0.85, messages: ['⭐ Le destin hésite...', '🥁 Roulement de tambour...', '🎭 Le suspense monte...'] },
        { until: 1.01, messages: ['🌟 Plus que quelques secondes...', '💝 Le binôme se révèle...', '🎉 Tout près du but...'] }
    ];

    /* ------------------------------------------------------------------
       2. NOYAU PUR (testable sans navigateur)
       ------------------------------------------------------------------ */

    function cleanName(value) {
        return String(value == null ? '' : value)
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function normalizeText(value) {
        return cleanName(value)
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLocaleLowerCase('fr');
    }

    function identityKey(prenom, nom) {
        return normalizeText(prenom) + '|' + normalizeText(nom);
    }

    function displayName(person) {
        return [person.prenom, person.nom].filter(Boolean).join(' ');
    }

    // Mélange de Fisher-Yates sur une copie ; rng doit renvoyer un réel dans [0, 1[.
    function shuffle(items, rng) {
        const random = rng || Math.random;
        const copy = items.slice();
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            const tmp = copy[i];
            copy[i] = copy[j];
            copy[j] = tmp;
        }
        return copy;
    }

    function pairingSignature(binomes) {
        return binomes.map(b => b.parrain.id + '>' + b.cadet.id).sort().join('|');
    }

    function assertValidGroup(list, label) {
        if (!Array.isArray(list) || list.length === 0) {
            throw new Error(label === 'parrains'
                ? 'Ajoutez au moins un parrain avant de lancer le tirage.'
                : 'Ajoutez au moins un cadet avant de lancer le tirage.');
        }
        const ids = new Set(list.map(p => p.id));
        if (ids.size !== list.length) {
            throw new Error('Données invalides : deux ' + label + ' partagent le même identifiant.');
        }
    }

    function buildOnce(parrains, cadets, strategy, rng) {
        const P = shuffle(parrains, rng);
        const C = shuffle(cadets, rng);
        let pairs;
        let unassignedParrains = [];
        let unassignedCadets = [];

        if (strategy === STRATEGIES.UNIQUE || P.length === C.length) {
            // Chaque participant apparaît au plus une fois. Le sous-ensemble
            // laissé de côté (côté le plus nombreux) est tiré au sort.
            const n = Math.min(P.length, C.length);
            pairs = [];
            for (let i = 0; i < n; i++) pairs.push([P[i], C[i]]);
            unassignedParrains = P.slice(n);
            unassignedCadets = C.slice(n);
        } else {
            // Tout le monde est associé. Le côté le plus nombreux est parcouru une fois ;
            // le côté le moins nombreux est réutilisé par cycles de listes mélangées,
            // donc le nombre d’associations par personne ne diffère jamais de plus de 1.
            const parrainsLarger = P.length > C.length;
            const large = parrainsLarger ? P : C;
            const small = parrainsLarger ? C : P;
            const sequence = [];
            while (sequence.length < large.length) {
                sequence.push(...shuffle(small, rng));
            }
            sequence.length = large.length;
            pairs = shuffle(large.map((member, i) =>
                parrainsLarger ? [member, sequence[i]] : [sequence[i], member]), rng);
        }

        const binomes = pairs.map(([parrain, cadet], i) => ({ numero: i + 1, parrain, cadet }));
        return { strategy, binomes, unassignedParrains, unassignedCadets, signature: pairingSignature(binomes) };
    }

    function countBy(binomes, side) {
        const counts = new Map();
        binomes.forEach(b => counts.set(b[side].id, (counts.get(b[side].id) || 0) + 1));
        return counts;
    }

    function computeStats(plan, parrainsTotal, cadetsTotal) {
        const pc = Array.from(countBy(plan.binomes, 'parrain').values());
        const cc = Array.from(countBy(plan.binomes, 'cadet').values());
        return {
            parrainsTotal,
            cadetsTotal,
            binomesCount: plan.binomes.length,
            minPerParrain: Math.min(...pc),
            maxPerParrain: Math.max(...pc),
            minPerCadet: Math.min(...cc),
            maxPerCadet: Math.max(...cc)
        };
    }

    /**
     * Calcule l’ensemble des binômes EN MÉMOIRE (aucun affichage).
     * Options : strategy ('unique' | 'equilibre'), rng, avoidSignature (évite de
     * reproduire exactement le tirage précédent lorsque c’est possible).
     */
    function buildPairings(parrains, cadets, options) {
        const opts = options || {};
        const strategy = opts.strategy || CONFIG.defaultStrategy;
        const rng = opts.rng || Math.random;
        const maxAttempts = opts.maxAttempts || 25;

        assertValidGroup(parrains, 'parrains');
        assertValidGroup(cadets, 'cadets');
        if (strategy !== STRATEGIES.UNIQUE && strategy !== STRATEGIES.BALANCED) {
            throw new Error('Stratégie de répartition inconnue : ' + strategy);
        }

        let plan = null;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            plan = buildOnce(parrains, cadets, strategy, rng);
            if (!opts.avoidSignature || plan.signature !== opts.avoidSignature) break;
        }
        plan.stats = computeStats(plan, parrains.length, cadets.length);
        return plan;
    }

    function plural(n, singular, pluralForm) {
        return n + ' ' + (n > 1 ? pluralForm : singular);
    }

    // Texte explicatif du tirage : ne promet jamais plus que ce que les règles garantissent.
    function describePlan(plan) {
        const s = plan.stats;
        const head = plural(s.parrainsTotal, 'parrain', 'parrains') + ' et ' +
            plural(s.cadetsTotal, 'cadet', 'cadets') + ' : ' +
            plural(s.binomesCount, 'binôme', 'binômes') + '.';
        const lines = [head];

        if (s.parrainsTotal === s.cadetsTotal) {
            lines.push('Effectifs égaux : chaque participant apparaît une seule fois.');
        } else if (plan.strategy === STRATEGIES.UNIQUE) {
            lines.push('Effectifs inégaux, règle « sans répétition » : chaque participant apparaît au plus une fois.');
            if (plan.unassignedParrains.length) {
                lines.push(leftOutText(plan.unassignedParrains.length, 'parrain', 'parrains'));
            }
            if (plan.unassignedCadets.length) {
                lines.push(leftOutText(plan.unassignedCadets.length, 'cadet', 'cadets'));
            }
        } else if (s.parrainsTotal > s.cadetsTotal) {
            lines.push('Effectifs inégaux, règle « tout le monde participe » : chaque parrain reçoit un cadet et ' +
                'chaque cadet est associé à ' + rangeText(s.minPerCadet, s.maxPerCadet, 'parrain', 'parrains') +
                ' (écart maximal de 1).');
        } else {
            lines.push('Effectifs inégaux, règle « tout le monde participe » : chaque cadet reçoit un parrain et ' +
                'chaque parrain accompagne ' + rangeText(s.minPerParrain, s.maxPerParrain, 'cadet', 'cadets') +
                ' (écart maximal de 1).');
        }
        return lines.join(' ');
    }

    function leftOutText(n, singular, pluralForm) {
        return n > 1
            ? n + ' ' + pluralForm + ' ne seront pas associés (tirage au sort) ; leurs noms seront indiqués à la fin.'
            : '1 ' + singular + ' ne sera pas associé (tirage au sort) ; son nom sera indiqué à la fin.';
    }

    function rangeText(min, max, singular, pluralForm) {
        return min === max ? plural(max, singular, pluralForm) : min + ' ou ' + max + ' ' + pluralForm;
    }

    /* --- Données de démonstration : génération contrôlée de noms fictifs --- */

    const DEMO_PRENOMS = [
        'Adama', 'Aïcha', 'Alexis', 'Amadou', 'Anaïs', 'Axel', 'Aya', 'Awa', 'Baptiste', 'Bintou',
        'Camille', 'Cédric', 'Clémence', 'Diane', 'Dylan', 'Élodie', 'Estelle', 'Fatou', 'Florian', 'Gabriel',
        'Ghislain', 'Grâce', 'Hélène', 'Inès', 'Ismaël', 'Jade', 'Jonas', 'Kévin', 'Léonie', 'Louis',
        'Lucie', 'Maëlle', 'Mamadou', 'Manon', 'Mathis', 'Mehdi', 'Nadia', 'Nathan', 'Océane', 'Olivier',
        'Pauline', 'Quentin', 'Rachida', 'Raphaël', 'Romane', 'Salif', 'Samuel', 'Sarah', 'Sékou', 'Sofiane',
        'Solène', 'Tanguy', 'Thaïs', 'Théo', 'Valentine', 'Victor', 'Yanis', 'Yasmine', 'Yves', 'Zoé'
    ];

    const DEMO_NOMS = [
        'Adjovi', 'Aubert', 'Bamba', 'Barbier', 'Benali', 'Bertrand', 'Blanchard', 'Boucher', 'Bouvier', 'Brunet',
        'Camara', 'Chevalier', 'Colin', 'Coulibaly', 'Delmas', 'Denis', 'Diallo', 'Diomandé', 'Dumont', 'Faure',
        'Fofana', 'Fontaine', 'Gauthier', 'Gnahoré', 'Guérin', 'Haddad', 'Kaboré', 'Kassi', 'Lambert', 'Lemaire',
        'Mansouri', 'Marchand', 'Mercier', 'Morel', 'N’Guessan', 'Ouattara', 'Perrin', 'Picard', 'Rey', 'Roussel',
        'Sanogo', 'Sidibé', 'Tahiri', 'Traoré', 'Vidal', 'Yao', 'Zadi', 'Lefèvre', 'Moulin', 'Garnier',
        'Dupuis', 'Charpentier', 'Bailly', 'Cissé', 'Doumbia', 'Ferrand', 'Gomez', 'Hamidi', 'Joly', 'Laurent'
    ];

    const DEMO_SCENARIOS = [
        { id: 'equilibre', parrains: 6, cadets: 6 },
        { id: 'plus-parrains', parrains: 8, cadets: 5 },
        { id: 'plus-cadets', parrains: 5, cadets: 8 },
        { id: 'petit-comite', parrains: 3, cadets: 4 },
        { id: 'grande-promo', parrains: 12, cadets: 10 },
        { id: 'un-parrain', parrains: 1, cadets: 4 },
        { id: 'un-cadet', parrains: 4, cadets: 1 }
    ].map(s => Object.assign({}, s, {
        label: plural(s.parrains, 'parrain', 'parrains') + ' · ' + plural(s.cadets, 'cadet', 'cadets')
    }));

    // Tire des identités fictives sans doublon de prénom ni de nom dans un même jeu.
    function generateDemoSet(scenario, rng) {
        const total = scenario.parrains + scenario.cadets;
        const prenoms = shuffle(DEMO_PRENOMS, rng);
        const noms = shuffle(DEMO_NOMS, rng);
        const people = [];
        for (let i = 0; i < total; i++) people.push({ prenom: prenoms[i], nom: noms[i] });
        return { parrains: people.slice(0, scenario.parrains), cadets: people.slice(scenario.parrains) };
    }

    // Choisit un scénario aléatoire, différent du précédent lorsque c’est possible.
    function pickDemoScenario(lastId, rng) {
        const random = rng || Math.random;
        const candidates = DEMO_SCENARIOS.filter(s => s.id !== lastId);
        return candidates[Math.floor(random() * candidates.length)];
    }

    /* --- Avatars générés (SVG) --- */

    const AVATAR_PALETTES = {
        parrain: [['#667eea', '#764ba2'], ['#4facfe', '#6a5acd'], ['#5f6fd8', '#9b59b6'], ['#3a7bd5', '#6c5ce7'], ['#7f7fd5', '#5c4a9c']],
        cadet: [['#f0932b', '#f9ca24'], ['#ff7e5f', '#feb47b'], ['#f6a04d', '#f7d070'], ['#ee5a24', '#fbc531'], ['#e17055', '#fdcb6e']]
    };

    function hashString(text) {
        let h = 2166136261;
        for (const ch of text) {
            h ^= ch.codePointAt(0);
            h = Math.imul(h, 16777619);
        }
        return h >>> 0;
    }

    function escapeXml(text) {
        return text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
    }

    function getInitials(prenom, nom) {
        const first = Array.from(cleanName(prenom))[0] || '';
        const second = Array.from(cleanName(nom))[0] || '';
        return (first + second).toLocaleUpperCase('fr') || '?';
    }

    function generateAvatar(initials, role, seedText) {
        const palettes = AVATAR_PALETTES[role] || AVATAR_PALETTES.parrain;
        const h = hashString(role + '|' + (seedText || initials));
        const colors = palettes[h % palettes.length];
        const cx = 40 + ((h >>> 3) % 120);
        const cy = 30 + ((h >>> 7) % 50);
        const r = 40 + ((h >>> 11) % 40);
        const fontSize = Array.from(initials).length > 1 ? 74 : 90;
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">' +
            '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
            '<stop offset="0" stop-color="' + colors[0] + '"/><stop offset="1" stop-color="' + colors[1] + '"/>' +
            '</linearGradient></defs>' +
            '<rect width="200" height="200" rx="100" fill="url(#g)"/>' +
            '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="#fff" fill-opacity="0.12"/>' +
            '<text x="100" y="' + (100 + fontSize * 0.35) + '" text-anchor="middle" fill="#fff" ' +
            'font-family="Segoe UI, Arial, sans-serif" font-size="' + fontSize + '" font-weight="700">' +
            escapeXml(initials) + '</text></svg>';
        return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    }

    /* --- Validation des photos importées --- */

    const ALLOWED_PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

    function validatePhotoFile(file, maxBytes) {
        const limit = maxBytes || CONFIG.maxPhotoBytes;
        if (!file) return null;
        if (ALLOWED_PHOTO_TYPES.indexOf(file.type) === -1) {
            return 'Format de photo non pris en charge (PNG, JPEG, GIF ou WebP uniquement).';
        }
        if (file.size === 0) return 'Le fichier photo est vide.';
        if (file.size > limit) {
            return 'La photo est trop lourde (maximum ' + Math.round(limit / 1048576) + ' Mo).';
        }
        return null;
    }

    function sleep(ms, signal) {
        return new Promise((resolve, reject) => {
            if (signal && signal.aborted) { reject(makeAbortError()); return; }
            const onAbort = () => { clearTimeout(timer); reject(makeAbortError()); };
            const timer = setTimeout(() => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve();
            }, ms);
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
        });
    }

    function makeAbortError() {
        const err = new Error('Séquence annulée');
        err.name = 'AbortError';
        return err;
    }

    function isAbortError(err) {
        return Boolean(err) && err.name === 'AbortError';
    }

    /* ------------------------------------------------------------------
       3. MOTEUR AUDIO (Web Audio API, sons générés, aucune dépendance)
       ------------------------------------------------------------------ */

    function createAudioEngine(win, storage) {
        let ctx = null;
        let master = null;
        let usable = true;
        let enabled = true;
        const live = new Set();

        try {
            if (storage && storage.getItem(CONFIG.soundStorageKey) === 'off') enabled = false;
        } catch (err) {
            console.warn('Préférence de son non lisible (stockage local indisponible).', err);
        }

        // À appeler depuis un geste explicite de l’utilisateur (clic).
        function prime() {
            if (!enabled || !usable) return false;
            try {
                if (!ctx) {
                    const AudioCtor = win.AudioContext || win.webkitAudioContext;
                    if (!AudioCtor) { usable = false; return false; }
                    ctx = new AudioCtor();
                }
                if (ctx.state === 'suspended') {
                    const p = ctx.resume();
                    if (p && typeof p.catch === 'function') {
                        p.catch(err => console.warn('Audio : le navigateur a refusé la lecture, le tirage continue sans son.', err));
                    }
                }
                return true;
            } catch (err) {
                console.warn('Audio indisponible, le tirage continue sans son.', err);
                usable = false;
                return false;
            }
        }

        function output() {
            if (!ctx || !enabled || !usable) return null;
            if (!master) {
                master = ctx.createGain();
                master.gain.value = CONFIG.masterVolume;
                master.connect(ctx.destination);
            }
            return master;
        }

        function tone(freq, o) {
            const out = output();
            if (!out) return;
            const at = o.at || 0;
            const dur = o.dur || 0.15;
            const peak = o.peak || 0.1;
            const attack = o.attack || 0.01;
            try {
                const t0 = ctx.currentTime + at;
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = o.type || 'sine';
                osc.frequency.setValueAtTime(freq, t0);
                if (o.glideTo) osc.frequency.exponentialRampToValueAtTime(o.glideTo, t0 + dur);
                gain.gain.setValueAtTime(0.0001, t0);
                gain.gain.exponentialRampToValueAtTime(peak, t0 + attack);
                gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
                osc.connect(gain);
                gain.connect(out);
                osc.start(t0);
                osc.stop(t0 + dur + 0.05);
                live.add(osc);
                osc.onended = () => { live.delete(osc); gain.disconnect(); };
            } catch (err) {
                console.warn('Audio : son ignoré.', err);
            }
        }

        function stopAll() {
            const bus = master;
            master = null;
            if (!ctx) { live.clear(); return; }
            try {
                if (bus) {
                    const now = ctx.currentTime;
                    bus.gain.cancelScheduledValues(now);
                    bus.gain.setTargetAtTime(0.0001, now, 0.015);
                }
                live.forEach(osc => osc.stop(ctx.currentTime + 0.06));
            } catch (err) {
                console.warn('Audio : arrêt des sons incomplet.', err);
            }
            live.clear();
        }

        // Montée discrète qui se termine à l’instant de la révélation.
        function startSuspense(totalSeconds) {
            stopAll();
            const rise = Math.min(CONFIG.riserSeconds, totalSeconds);
            tone(260, {
                at: Math.max(0, totalSeconds - rise), dur: rise, glideTo: 880,
                type: 'sine', peak: 0.05, attack: rise * 0.97
            });
        }

        function tick(progress) {
            tone(600 + 900 * progress, { dur: 0.06, type: 'triangle', peak: 0.035 });
        }

        function reveal(isFinal) {
            const notes = [523.25, 659.25, 783.99, 1046.5];
            notes.forEach((f, i) => {
                tone(f, { at: i * 0.09, dur: 1.1, type: 'sine', peak: 0.16, attack: 0.02 });
                tone(f * 2, { at: i * 0.09, dur: 0.7, type: 'triangle', peak: 0.04, attack: 0.02 });
            });
            if (isFinal) {
                tone(1318.5, { at: 0.42, dur: 1.6, type: 'sine', peak: 0.12, attack: 0.03 });
                tone(1567.98, { at: 0.5, dur: 1.8, type: 'sine', peak: 0.09, attack: 0.03 });
            }
        }

        function setEnabled(value) {
            enabled = Boolean(value);
            try {
                if (storage) storage.setItem(CONFIG.soundStorageKey, enabled ? 'on' : 'off');
            } catch (err) {
                console.warn('Préférence de son non enregistrée.', err);
            }
            if (!enabled) stopAll();
        }

        return {
            prime, startSuspense, tick, reveal, stopAll, setEnabled,
            isEnabled: () => enabled,
            isUsable: () => usable
        };
    }

    /* ------------------------------------------------------------------
       4. APPLICATION
       ------------------------------------------------------------------ */

    const REQUIRED_IDS = [
        'parrainsList', 'cadetsList', 'parrainsCount', 'cadetsCount',
        'parrainForm', 'cadetForm', 'parrainNom', 'cadetNom', 'parrainPrenom', 'cadetPrenom',
        'parrainPhoto', 'cadetPhoto', 'ajouterParrain', 'ajouterCadet',
        'genererTirage', 'resetTirage', 'chargerDemo', 'binomeSuivant',
        'strategie', 'demoScenario', 'toggleSon', 'statusMessage',
        'suspenseArea', 'suspenseParrain', 'suspenseCadet', 'suspenseText', 'suspenseProgressBar',
        'currentBinome', 'binomesList', 'progressCount', 'planSummary', 'unassignedBox'
    ];

    // Construction d’éléments DOM sans innerHTML : les chaînes sont toujours du texte.
    function h(tag, props) {
        const node = document.createElement(tag);
        const attrs = props || {};
        Object.keys(attrs).forEach(key => {
            const value = attrs[key];
            if (value == null || value === false) return;
            if (key === 'class') node.className = value;
            else if (key === 'text') node.textContent = value;
            else if (key === 'dataset') Object.assign(node.dataset, value);
            else node.setAttribute(key, value === true ? '' : String(value));
        });
        for (let i = 2; i < arguments.length; i++) node.append(arguments[i]);
        return node;
    }

    function restartAnimation(node, className) {
        node.classList.remove(className);
        void node.offsetWidth; // force le recalcul : l’animation repart de zéro
        node.classList.add(className);
    }

    function initApp() {
        const els = {};
        const missing = REQUIRED_IDS.filter(id => {
            els[id] = document.getElementById(id);
            return !els[id];
        });
        if (missing.length) {
            throw new Error('CadetLink : éléments HTML introuvables : ' + missing.join(', '));
        }

        let storage = null;
        try { storage = global.localStorage; } catch (err) { console.warn('Stockage local indisponible.', err); }
        const audio = createAudioEngine(global, storage);
        const clock = () => (global.performance && typeof global.performance.now === 'function'
            ? global.performance.now() : Date.now());
        const prefersReducedMotion = () =>
            typeof global.matchMedia === 'function' && global.matchMedia('(prefers-reduced-motion: reduce)').matches;

        /* --- État --- */
        const state = {
            parrains: [],
            cadets: [],
            phase: PHASES.READY,
            plan: null,            // binômes calculés en mémoire
            revealed: [],          // binômes déjà révélés (ce que montre l’historique)
            currentIndex: -1,      // index du binôme présenté dans plan.binomes
            controller: null,      // AbortController du tirage en cours
            lastSignature: null,
            lastDemoId: null
        };
        let idCounter = 0;
        const photoTemp = { parrain: null, cadet: null };
        const photoToken = { parrain: 0, cadet: 0 };

        /* --- Messages --- */
        function showStatus(message, type) {
            els.statusMessage.textContent = message;
            els.statusMessage.dataset.type = type || 'info';
            els.statusMessage.hidden = false;
        }

        function clearStatus() {
            els.statusMessage.textContent = '';
            els.statusMessage.hidden = true;
            delete els.statusMessage.dataset.type;
        }

        /* --- Participants --- */
        function makeParticipant(role, prenom, nom, photo, isDemo) {
            idCounter += 1;
            return {
                id: role.charAt(0) + idCounter,
                role,
                prenom,
                nom,
                photo: photo || generateAvatar(getInitials(prenom, nom), role, prenom + ' ' + nom),
                demo: Boolean(isDemo)
            };
        }

        function listOf(role) { return role === 'parrain' ? state.parrains : state.cadets; }

        function findIdentityConflict(prenom, nom) {
            const key = identityKey(prenom, nom);
            if (state.parrains.some(p => identityKey(p.prenom, p.nom) === key)) return 'parrain';
            if (state.cadets.some(c => identityKey(c.prenom, c.nom) === key)) return 'cadet';
            return null;
        }

        function photoImg(person, className, decorative) {
            const img = h('img', { class: className, alt: decorative ? '' : displayName(person) });
            const fallback = generateAvatar(getInitials(person.prenom, person.nom), person.role, person.prenom + ' ' + person.nom);
            img.addEventListener('error', () => {
                if (img.src !== fallback) img.src = fallback;
            });
            img.src = person.photo;
            return img;
        }

        function renderParticipants(role) {
            const items = listOf(role);
            const listEl = role === 'parrain' ? els.parrainsList : els.cadetsList;
            const countEl = role === 'parrain' ? els.parrainsCount : els.cadetsCount;
            countEl.textContent = String(items.length);
            if (items.length === 0) {
                listEl.replaceChildren(h('p', {
                    class: 'empty-message',
                    text: role === 'parrain' ? 'Aucun parrain ajouté' : 'Aucun cadet ajouté'
                }));
                return;
            }
            const roleLabel = role === 'parrain' ? 'Parrain (2e année)' : 'Cadet (1re année)';
            listEl.replaceChildren(...items.map(p => h('div', { class: 'participant-item' },
                photoImg(p, 'participant-photo', false),
                h('div', { class: 'participant-info' },
                    h('div', { class: 'participant-name', text: displayName(p) }),
                    h('div', { class: 'participant-role', text: roleLabel })),
                h('button', {
                    type: 'button',
                    class: 'delete-btn',
                    dataset: { id: p.id, role },
                    'aria-label': 'Supprimer ' + displayName(p),
                    text: '🗑️ Supprimer'
                }))));
        }

        // Avant toute modification de la liste : invalide proprement un tirage existant.
        function invalidateDraw() {
            if (state.phase === PHASES.READY) return { proceed: true, hadDraw: false };
            if (state.phase === PHASES.SUSPENSE || state.phase === PHASES.REVEALED) {
                const ok = global.confirm('Un tirage est en cours (' + state.revealed.length + ' binôme(s) révélé(s)). ' +
                    'Modifier la liste va l’annuler. Continuer ?');
                if (!ok) return { proceed: false, hadDraw: true };
            }
            resetDraw();
            state.lastSignature = null;
            return { proceed: true, hadDraw: true };
        }

        function addParticipant(role) {
            if (els[role === 'parrain' ? 'ajouterParrain' : 'ajouterCadet'].disabled) return; // photo en cours de lecture
            const prenom = cleanName(els[role + 'Prenom'].value).slice(0, CONFIG.maxNameLength);
            const nom = cleanName(els[role + 'Nom'].value).slice(0, CONFIG.maxNameLength);
            if (!prenom && !nom) {
                showStatus('Veuillez saisir au moins un nom ou un prénom.', 'error');
                els[role + 'Nom'].focus();
                return;
            }
            const conflict = findIdentityConflict(prenom, nom);
            if (conflict) {
                showStatus('« ' + displayName({ prenom, nom }) + ' » figure déjà parmi les ' +
                    (conflict === 'parrain' ? 'parrains' : 'cadets') +
                    '. Précisez l’identité (par exemple une initiale) pour distinguer deux homonymes.', 'error');
                return;
            }
            const guard = invalidateDraw();
            if (!guard.proceed) return;

            const person = makeParticipant(role, prenom, nom, photoTemp[role], false);
            listOf(role).push(person);
            state.lastSignature = null;
            renderParticipants(role);
            clearForm(role);
            updateControls();
            showStatus(displayName(person) + ' ajouté(e) comme ' + (role === 'parrain' ? 'parrain.' : 'cadet.') +
                (guard.hadDraw ? ' Le tirage précédent a été annulé car la liste a changé.' : ''), 'success');
        }

        function removeParticipant(role, id) {
            const list = listOf(role);
            const index = list.findIndex(p => p.id === id);
            if (index === -1) return;
            const guard = invalidateDraw();
            if (!guard.proceed) return;
            const removed = list.splice(index, 1)[0];
            state.lastSignature = null;
            renderParticipants(role);
            updateControls();
            showStatus(displayName(removed) + ' supprimé(e).' +
                (guard.hadDraw ? ' Le tirage a été annulé car la liste a changé.' : ''), 'info');
        }

        function clearForm(role) {
            els[role + 'Nom'].value = '';
            els[role + 'Prenom'].value = '';
            els[role + 'Photo'].value = '';
            photoTemp[role] = null;
            photoToken[role] += 1;
        }

        function setAddDisabled(role, disabled) {
            els[role === 'parrain' ? 'ajouterParrain' : 'ajouterCadet'].disabled = disabled;
        }

        function onPhotoChange(role, event) {
            const input = event.target;
            const file = input.files && input.files[0];
            photoTemp[role] = null;
            const token = ++photoToken[role];
            if (!file) { setAddDisabled(role, false); return; }

            const problem = validatePhotoFile(file);
            if (problem) {
                input.value = '';
                setAddDisabled(role, false);
                showStatus(problem, 'error');
                return;
            }
            setAddDisabled(role, true);
            const reader = new FileReader();
            const fail = () => {
                if (token !== photoToken[role]) return;
                input.value = '';
                setAddDisabled(role, false);
                showStatus('Lecture de la photo impossible. Choisissez un autre fichier.', 'error');
            };
            reader.onload = () => {
                if (token !== photoToken[role]) return;
                const result = reader.result;
                if (typeof result === 'string' && result.startsWith('data:image/')) {
                    photoTemp[role] = result;
                    setAddDisabled(role, false);
                } else {
                    fail();
                }
            };
            reader.onerror = fail;
            reader.onabort = fail;
            reader.readAsDataURL(file);
        }

        /* --- Boutons et état du tirage --- */
        function hasBothGroups() { return state.parrains.length > 0 && state.cadets.length > 0; }

        function updateControls() {
            const phase = state.phase;
            const suspense = phase === PHASES.SUSPENSE;
            const ready = hasBothGroups();

            els.genererTirage.disabled = suspense;
            els.genererTirage.classList.toggle('is-unavailable', !ready && !suspense);
            els.genererTirage.setAttribute('aria-disabled', String(suspense || !ready));
            els.genererTirage.title = ready ? '' : 'Ajoutez au moins un parrain et un cadet';

            els.binomeSuivant.disabled = phase !== PHASES.REVEALED;
            els.binomeSuivant.textContent = phase === PHASES.DONE ? '🏁 Terminé 🏁' : '⏩ Binôme suivant';

            els.strategie.disabled = suspense || phase === PHASES.REVEALED;
            els.chargerDemo.disabled = false;
            els.resetTirage.disabled = false;

            els.progressCount.textContent = state.revealed.length + ' / ' + (state.plan ? state.plan.binomes.length : 0);
        }

        function updateSoundButton() {
            const on = audio.isEnabled();
            els.toggleSon.setAttribute('aria-pressed', String(on));
            els.toggleSon.textContent = !audio.isUsable() ? '🔇 Son indisponible' : (on ? '🔊 Son activé' : '🔇 Son désactivé');
        }

        /* --- Réinitialisation (annule tout ce qui est asynchrone) --- */
        function resetDraw() {
            if (state.controller) {
                state.controller.abort();
                state.controller = null;
            }
            audio.stopAll();
            state.plan = null;
            state.revealed = [];
            state.currentIndex = -1;
            state.phase = PHASES.READY;

            els.currentBinome.replaceChildren();
            els.binomesList.replaceChildren(h('p', { class: 'empty-message', text: 'Aucun binôme généré pour le moment.' }));
            els.planSummary.hidden = true;
            els.planSummary.textContent = '';
            els.unassignedBox.hidden = true;
            els.unassignedBox.replaceChildren();
            hideSuspense();
            clearStatus();
            updateControls();
        }

        /* --- Suspense --- */
        // Garde la scène visible (utile sur mobile) ; sans animation si elle est réduite.
        function keepInView(node) {
            if (typeof node.scrollIntoView !== 'function') return;
            node.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        }

        function resetSuspenseFace(box) {
            box.querySelector('.suspense-photo').textContent = '❓';
            box.querySelector('.suspense-name').textContent = '???';
        }

        function hideSuspense() {
            els.suspenseArea.hidden = true;
            els.suspenseProgressBar.classList.remove('running');
            els.suspenseArea.dataset.stage = '1';
            els.suspenseText.textContent = SUSPENSE_STAGES[0].messages[0];
            resetSuspenseFace(els.suspenseParrain);
            resetSuspenseFace(els.suspenseCadet);
        }

        function prepareSuspense() {
            els.currentBinome.replaceChildren();
            resetSuspenseFace(els.suspenseParrain);
            resetSuspenseFace(els.suspenseCadet);
            els.suspenseArea.style.setProperty('--suspense-duration', SUSPENSE_DURATION_MS + 'ms');
            els.suspenseArea.dataset.stage = '1';
            els.suspenseText.textContent = SUSPENSE_STAGES[0].messages[0];
            els.suspenseArea.hidden = false;
            restartAnimation(els.suspenseProgressBar, 'running');
            keepInView(els.suspenseArea);
        }

        function setSuspenseFace(box, person) {
            const photo = box.querySelector('.suspense-photo');
            let img = photo.querySelector('img');
            if (!img) {
                photo.textContent = '';
                img = h('img', { alt: '' });
                photo.append(img);
            }
            img.src = person.photo;
            box.querySelector('.suspense-name').textContent = displayName(person);
            restartAnimation(img, 'swap');
        }

        function pickDifferent(pool, previous) {
            if (pool.length === 1) return pool[0];
            let choice;
            do { choice = pool[Math.floor(Math.random() * pool.length)]; } while (choice === previous);
            return choice;
        }

        function stageFor(progress) {
            const index = SUSPENSE_STAGES.findIndex(s => progress < s.until);
            return index === -1 ? SUSPENSE_STAGES.length - 1 : index;
        }

        function shuffleDelay(progress, reduced) {
            if (reduced) return CONFIG.reducedMotionIntervalMs;
            const eased = progress * progress;
            return CONFIG.shuffleIntervalFastMs +
                (CONFIG.shuffleIntervalSlowMs - CONFIG.shuffleIntervalFastMs) * eased;
        }

        /**
         * Suspense d’un binôme : se résout exactement SUSPENSE_DURATION_MS après
         * son démarrage, ou se rejette (AbortError) si le tirage est annulé.
         * Elle ne révèle rien : la révélation est faite par revealBinome().
         */
        async function startSuspense(signal, pools) {
            const reduced = prefersReducedMotion();
            prepareSuspense();
            audio.startSuspense(SUSPENSE_DURATION_MS / 1000);

            const start = clock();
            let lastParrain = null;
            let lastCadet = null;
            let lastMessage = '';

            for (;;) {
                const elapsed = clock() - start;
                if (elapsed >= SUSPENSE_DURATION_MS) break;
                const progress = elapsed / SUSPENSE_DURATION_MS;

                lastParrain = pickDifferent(pools.parrains, lastParrain);
                lastCadet = pickDifferent(pools.cadets, lastCadet);
                setSuspenseFace(els.suspenseParrain, lastParrain);
                setSuspenseFace(els.suspenseCadet, lastCadet);

                const stageIndex = stageFor(progress);
                const messages = SUSPENSE_STAGES[stageIndex].messages;
                const message = messages[Math.floor(elapsed / CONFIG.messageIntervalMs) % messages.length];
                els.suspenseArea.dataset.stage = String(stageIndex + 1);
                if (message !== lastMessage) {
                    els.suspenseText.textContent = message;
                    lastMessage = message;
                }
                audio.tick(progress);

                const remaining = SUSPENSE_DURATION_MS - elapsed;
                await sleep(Math.min(shuffleDelay(progress, reduced), remaining), signal);
            }
            if (signal.aborted) throw makeAbortError();
        }

        /* --- Révélation --- */
        function burstSparkles(card) {
            if (prefersReducedMotion()) return;
            const wrap = h('div', { class: 'sparkles', 'aria-hidden': 'true' });
            const count = 14;
            for (let i = 0; i < count; i++) {
                const spark = h('span', { class: 'sparkle' });
                spark.style.setProperty('--angle', (i * (360 / count) + Math.random() * 12) + 'deg');
                spark.style.setProperty('--dist', (80 + Math.random() * 70) + 'px');
                spark.style.setProperty('--delay', Math.round(Math.random() * 140) + 'ms');
                spark.addEventListener('animationend', () => {
                    spark.remove();
                    if (!wrap.childElementCount) wrap.remove();
                }, { once: true });
                wrap.append(spark);
            }
            card.append(wrap);
        }

        function renderCurrentBinome(binome, rank, total) {
            const member = (person, roleText, side) => h('div', { class: 'binome-member from-' + side },
                photoImg(person, 'binome-photo', false),
                h('div', { class: 'binome-role', text: roleText }),
                h('div', { class: 'binome-name', text: displayName(person) }));

            const card = h('div', { class: 'binome-card reveal' },
                h('div', { class: 'binome-halo', 'aria-hidden': 'true' }),
                member(binome.parrain, '⭐ Parrain (2e année)', 'left'),
                h('div', { class: 'binome-vs', 'aria-hidden': 'true', text: '💛' }),
                member(binome.cadet, '🌟 Cadet (1re année)', 'right'));
            burstSparkles(card);

            els.currentBinome.replaceChildren(
                h('div', { class: 'binome-label', text: '🎉 Binôme n°' + rank + ' sur ' + total }),
                card);
        }

        function appendHistoryItem(binome, rank) {
            const empty = els.binomesList.querySelector('.empty-message');
            if (empty) empty.remove();
            els.binomesList.querySelectorAll('.just-added').forEach(n => n.classList.remove('just-added'));
            const side = (person, cls) => h('div', { class: cls },
                photoImg(person, 'history-photo', true),
                h('span', { class: 'history-name', text: displayName(person) }));
            els.binomesList.append(h('div', { class: 'binome-history-item just-added', dataset: { numero: String(rank) } },
                h('div', { class: 'binome-history-members' },
                    side(binome.parrain, 'history-parrain'),
                    h('span', { 'aria-hidden': 'true', text: '💛' }),
                    side(binome.cadet, 'history-cadet')),
                h('div', { class: 'binome-history-number', text: '#' + rank })));
            els.binomesList.scrollTop = els.binomesList.scrollHeight;
        }

        function renderUnassigned(plan) {
            const groups = [
                ['Parrains sans binôme', plan.unassignedParrains],
                ['Cadets sans binôme', plan.unassignedCadets]
            ].filter(entry => entry[1].length > 0);
            if (groups.length === 0) {
                els.unassignedBox.hidden = true;
                els.unassignedBox.replaceChildren();
                return;
            }
            els.unassignedBox.replaceChildren(
                h('strong', { text: '⚠️ Participants non associés (effectifs inégaux)' }),
                ...groups.map(([label, people]) =>
                    h('p', { text: label + ' : ' + people.map(displayName).join(', ') })));
            els.unassignedBox.hidden = false;
        }

        function revealBinome(binome) {
            const total = state.plan.binomes.length;
            const rank = state.revealed.length + 1;
            const isLast = rank === total;
            state.revealed.push(binome);
            audio.reveal(isLast);
            els.suspenseArea.hidden = true;
            els.suspenseProgressBar.classList.remove('running');
            renderCurrentBinome(binome, rank, total);
            appendHistoryItem(binome, rank);
            keepInView(els.currentBinome);
        }

        function finishDraw() {
            state.phase = PHASES.DONE;
            renderUnassigned(state.plan);
            const extra = state.plan.unassignedParrains.length + state.plan.unassignedCadets.length > 0
                ? ' Certains participants n’ont pas de binôme : voir la liste ci-dessous.' : '';
            showStatus('🎉 Tous les binômes ont été révélés (' + state.plan.binomes.length + ' sur ' +
                state.plan.binomes.length + ').' + extra, 'success');
        }

        async function revealNext() {
            if (state.phase === PHASES.SUSPENSE || !state.plan || !state.controller) return;
            const nextIndex = state.currentIndex + 1;
            if (nextIndex >= state.plan.binomes.length) return;

            const signal = state.controller.signal;
            const binome = state.plan.binomes[nextIndex];
            state.phase = PHASES.SUSPENSE;
            state.currentIndex = nextIndex;
            updateControls();

            try {
                await startSuspense(signal, { parrains: state.parrains.slice(), cadets: state.cadets.slice() });
                if (signal.aborted) return;
                revealBinome(binome);
                if (state.revealed.length === state.plan.binomes.length) finishDraw();
                else state.phase = PHASES.REVEALED;
                updateControls();
            } catch (err) {
                if (isAbortError(err) || signal.aborted) return;
                console.error('CadetLink : échec de la séquence de révélation.', err);
                audio.stopAll();
                hideSuspense();
                state.currentIndex = state.revealed.length - 1;
                if (state.revealed.length === 0) {
                    resetDraw();
                } else {
                    state.phase = PHASES.REVEALED;
                    updateControls();
                }
                showStatus('Une erreur est survenue pendant la révélation : ' + err.message +
                    (state.revealed.length ? ' Vous pouvez réessayer avec « Binôme suivant ».' : ' Relancez le tirage.'), 'error');
            }
        }

        /* --- Génération --- */
        async function onGenerate() {
            if (state.phase === PHASES.SUSPENSE) return;
            if (!hasBothGroups()) {
                showStatus(state.parrains.length === 0 && state.cadets.length === 0
                    ? 'Ajoutez au moins un parrain et un cadet pour lancer le tirage.'
                    : (state.parrains.length === 0
                        ? 'Ajoutez au moins un parrain pour lancer le tirage.'
                        : 'Ajoutez au moins un cadet pour lancer le tirage.'), 'error');
                return;
            }
            if (state.phase === PHASES.REVEALED &&
                !global.confirm('Un tirage est en cours (' + state.revealed.length + ' binôme(s) révélé(s)). ' +
                    'Le relancer effacera les binômes déjà révélés. Continuer ?')) {
                return;
            }

            audio.prime();
            updateSoundButton();
            resetDraw();

            let plan;
            try {
                plan = buildPairings(state.parrains, state.cadets, {
                    strategy: els.strategie.value,
                    avoidSignature: state.lastSignature
                });
            } catch (err) {
                showStatus(err.message, 'error');
                return;
            }
            state.plan = plan;
            state.lastSignature = plan.signature;
            state.controller = new AbortController();
            els.planSummary.textContent = describePlan(plan);
            els.planSummary.hidden = false;
            await revealNext();
        }

        async function onNext() {
            if (state.phase !== PHASES.REVEALED) return;
            audio.prime();
            await revealNext();
        }

        /* --- Données de démonstration --- */
        function onLoadDemo() {
            const hasRealData = state.parrains.concat(state.cadets).some(p => !p.demo);
            const drawActive = state.phase === PHASES.SUSPENSE || state.phase === PHASES.REVEALED;
            if (hasRealData || drawActive) {
                const reasons = [];
                if (hasRealData) reasons.push('remplacer les participants saisis manuellement');
                if (drawActive) reasons.push('annuler le tirage en cours');
                if (!global.confirm('Charger un jeu de démonstration va ' + reasons.join(' et ') + '. Continuer ?')) return;
            }

            const chosenId = els.demoScenario.value;
            const scenario = chosenId === 'random'
                ? pickDemoScenario(state.lastDemoId)
                : DEMO_SCENARIOS.find(s => s.id === chosenId) || pickDemoScenario(state.lastDemoId);
            state.lastDemoId = scenario.id;

            const set = generateDemoSet(scenario);
            resetDraw();
            state.lastSignature = null;
            state.parrains = set.parrains.map(p => makeParticipant('parrain', p.prenom, p.nom, null, true));
            state.cadets = set.cadets.map(c => makeParticipant('cadet', c.prenom, c.nom, null, true));
            renderParticipants('parrain');
            renderParticipants('cadet');
            updateControls();
            showStatus('📋 Jeu de démonstration chargé : ' + scenario.label + '. Les données précédentes ont été remplacées.', 'success');
        }

        /* --- Événements (enregistrés une seule fois) --- */
        const guarded = fn => async (...args) => {
            try {
                await fn(...args);
            } catch (err) {
                if (isAbortError(err)) return;
                console.error('CadetLink : erreur inattendue.', err);
                showStatus('Une erreur inattendue est survenue : ' + err.message, 'error');
            }
        };

        ['parrain', 'cadet'].forEach(role => {
            els[role + 'Form'].addEventListener('submit', guarded(event => {
                event.preventDefault();
                addParticipant(role);
            }));
            els[role + 'Photo'].addEventListener('change', event => onPhotoChange(role, event));
            (role === 'parrain' ? els.parrainsList : els.cadetsList).addEventListener('click', event => {
                const button = event.target.closest('button[data-id]');
                if (button) removeParticipant(button.dataset.role, button.dataset.id);
            });
        });

        els.genererTirage.addEventListener('click', guarded(onGenerate));
        els.binomeSuivant.addEventListener('click', guarded(onNext));
        els.resetTirage.addEventListener('click', guarded(() => {
            resetDraw();
            showStatus('Tirage réinitialisé. Les listes de participants sont conservées.', 'info');
        }));
        els.chargerDemo.addEventListener('click', guarded(onLoadDemo));
        els.toggleSon.addEventListener('click', guarded(() => {
            audio.setEnabled(!audio.isEnabled());
            if (audio.isEnabled()) audio.prime();
            updateSoundButton();
        }));

        /* --- Initialisation --- */
        DEMO_SCENARIOS.forEach(s => els.demoScenario.append(h('option', { value: s.id, text: s.label })));
        els.strategie.value = CONFIG.defaultStrategy;
        renderParticipants('parrain');
        renderParticipants('cadet');
        resetDraw();
        updateSoundButton();

        return {
            getState: () => ({
                phase: state.phase,
                parrains: state.parrains.length,
                cadets: state.cadets.length,
                planned: state.plan ? state.plan.binomes.length : 0,
                revealed: state.revealed.length,
                currentIndex: state.currentIndex,
                // Aide au diagnostic et aux tests : ordre prévu des binômes (noms uniquement).
                plan: state.plan ? state.plan.binomes.map(b => [displayName(b.parrain), displayName(b.cadet)]) : null
            })
        };
    }

    /* ------------------------------------------------------------------
       Exports : navigateur (window.CadetLink) et Node (tests unitaires)
       ------------------------------------------------------------------ */
    const api = {
        SUSPENSE_DURATION_MS, CONFIG, STRATEGIES, PHASES,
        cleanName, normalizeText, identityKey, displayName, shuffle,
        buildPairings, describePlan,
        DEMO_PRENOMS, DEMO_NOMS, DEMO_SCENARIOS, generateDemoSet, pickDemoScenario,
        generateAvatar, getInitials, validatePhotoFile,
        sleep, isAbortError, createAudioEngine, initApp
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (typeof document !== 'undefined') {
        global.CadetLink = api;
        api.app = initApp();
    }
})(typeof window !== 'undefined' ? window : globalThis);
