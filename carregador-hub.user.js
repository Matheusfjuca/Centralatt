// ==UserScript==
// @name         Carregador do Hub APOSENTADOS
// @namespace    tw-hub-loader-aposentados
// @version      1.4
// @note         1.4: melhorias: manda o token do painel aberto (X-AP-Tk) e o 403 não apaga mais a cópia guardada.
// @description  Liga o Ferramentas-Tropas-Hub (⚔️) em QUALQUER página do jogo, fora das abas Tropas/Defesa da tribo (onde os painéis normais já rodam). Puxa o Hub da VPS (pasta hub) e cacheia em IndexedDB (NÃO no localStorage, pra não competir pelo limite de ~5MB). NÃO mexe no Gerenciador estável — instale à parte.
// @author       APOSENTADOS
// @match        *://*.tribalwars.com.br/game.php*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      aposentados.centraltw.com.br
// @run-at       document-end
// ==/UserScript==
(function () {
    'use strict';

    const VPS_BASE_URL = 'https://aposentados.centraltw.com.br';
    const PASTA = 'hub';
    const ARQUIVO = 'hub-bundle.js';
    const TTL = 6 * 60 * 60 * 1000; // 6h
    // Cache em IndexedDB (não localStorage): o bundle é ~1MB e o localStorage tem só ~5MB compartilhado
    // com TODOS os scripts do mundo — colocar 1MB ali ajudava a estourar a cota e travar outros scripts.
    const DB_NAME = 'tw_hub_loader';
    const STORE = 'bundle';
    const KEY_ANTIGA = 'hub-bundle';   // até a 1.2: uma cópia só por navegador (de qualquer conta)

    // ---- Regra de página (pedido do dono) --------------------------------------------------------
    // Nas abas Tropas/Defesa da tribo (members_troops/members_defense) os painéis normais (standalone)
    // já rodam — então o Hub fica DESATIVADO ali. Em QUALQUER outra página, o Hub funciona.
    if (/mode=members_(troops|defense)/.test(location.href)) return;

    let gd = null;
    try { gd = unsafeWindow.game_data || (typeof game_data !== 'undefined' ? game_data : null); } catch (e) { gd = null; }
    if (!gd || !gd.player || !gd.world) return;

    const triboId = gd.player.ally;
    if (!triboId || String(triboId) === '0') return; // sem tribo, não há Hub (nem autorização)

    const nick = encodeURIComponent(gd.player.name || '');
    const mundo = encodeURIComponent(gd.world || '');
    const tId = encodeURIComponent(triboId);
    // 1.3: a cópia é POR CONTA. Com a licença embutida pela VPS, o Hub baixado para uma conta só roda nela; com uma cópia só, duas contas
    // no mesmo mundo e navegador rodavam (por até 6 h, sem ir à rede) a cópia da outra, a guarda barrava e o Hub não subia.
    const NICK_N = String(gd.player.name || '').normalize('NFC').replace(/\s/g, '').toLowerCase();
    const KEY = 'hub-bundle|' + gd.world + '|' + NICK_N;

    // ---- Token do painel (docs/EXIGIR-TOKEN.md) ----------------------------------------------------
    // O token (HMAC de nick|mundo|janela de 10 min) só o painel APOSENTADOS sabe calcular: o segredo mora no painel ofuscado e
    // NÃO pode vir para este arquivo (que é aberto). O Tampermonkey não deixa um script ler o armazenamento do outro, então o
    // carregador PEDE o token ao painel aberto nesta mesma página: evento 'ap-tk-pedido' no document; o painel responde
    // 'ap-tk-resposta' com { id, tk } (só para o nick e o mundo desta página). Detalhe sempre em texto JSON (passa entre o
    // sandbox do Tampermonkey e a página em qualquer navegador). Sem painel, ou painel antigo que não responde: segue sem
    // token, como antes (o servidor em modo observação entrega igual). O token vai no cabeçalho X-AP-Tk, nunca na URL.
    function tokenDoPainel(esperaMs) {
        return new Promise(resolve => {
            const id = 'c' + Math.random().toString(36).slice(2) + Date.now().toString(36);
            let acabou = false, timer = null, repete = null;
            const ouvir = ev => {
                let r = null;
                try { r = JSON.parse(String((ev && ev.detail) || '')); } catch (e) { return; }
                if (!r || r.id !== id || typeof r.tk !== 'string' || !/^[0-9a-f]{32}$/i.test(r.tk)) return;
                fim(r.tk.toLowerCase());
            };
            const fim = tk => {
                if (acabou) return;
                acabou = true; clearTimeout(timer); clearInterval(repete);
                try { document.removeEventListener('ap-tk-resposta', ouvir); } catch (e) { }
                resolve(tk || '');
            };
            const pedir = () => { try { document.dispatchEvent(new CustomEvent('ap-tk-pedido', { detail: JSON.stringify({ id: id, nick: String(gd.player.name || ''), mundo: String(gd.world || '') }) })); } catch (e) { } };
            try { document.addEventListener('ap-tk-resposta', ouvir); } catch (e) { resolve(''); return; }
            timer = setTimeout(() => fim(''), esperaMs);
            repete = setInterval(pedir, 400);          // o painel pode ainda estar subindo: pergunta de novo até o tempo acabar
            pedir();                                   // (depois dos relógios: se a resposta vier na hora, fim() já os desliga)
        });
    }

    // 403 NÃO apaga mais a cópia (até a versão anterior apagava). 403 pode ser "sem licença" OU "veio sem token" (EXIGIR_TOKEN
    // ligado e o painel não respondeu): apagar faria o Hub sumir de quem tem licença. Agora roda a cópia guardada
    // (se tiver menos de RESERVA_403_MS desde o último download bom) e avisa na tela. Licença revogada continua parando: a
    // cópia vence em RESERVA_403_MS e, com a ofuscação ligada, a licença embutida nela vence antes disso.
    const RESERVA_403_MS = 7 * 24 * 60 * 60 * 1000;
    function avisar403(temCopia) {
        const msg = 'Carregador do Hub: o servidor recusou (403). Abra ou atualize o painel APOSENTADOS nesta página' +
            ' (é ele que libera o acesso dos carregadores) ou confira a licença.' + (temCopia ? ' Usando a cópia guardada.' : ' Sem cópia guardada: não carregou.');
        console.warn('[Carregador do Hub] ' + msg);
        try {
            const k = 'ap_carregador_403_hub';
            const ult = Number(sessionStorage.getItem(k) || 0);
            if (Date.now() - ult < 30 * 60 * 1000) return;               // na tela, no máximo 1 vez a cada 30 min por aba
            sessionStorage.setItem(k, String(Date.now()));
        } catch (e) { }
        try { if (unsafeWindow.UI && typeof unsafeWindow.UI.ErrorMessage === 'function') unsafeWindow.UI.ErrorMessage(msg, 10000); } catch (e) { }
    }

    // ---- Cache em IndexedDB ----------------------------------------------------------------------
    function idbOpen() {
        return new Promise((res, rej) => {
            const r = indexedDB.open(DB_NAME, 1);
            r.onupgradeneeded = e => { const db = e.target.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE); };
            r.onsuccess = e => res(e.target.result);
            r.onerror = () => rej(r.error);
        });
    }
    async function idbGet(chave) {
        try {
            const db = await idbOpen();
            return await new Promise(res => {
                const t = db.transaction(STORE, 'readonly').objectStore(STORE).get(chave || KEY);
                t.onsuccess = () => res(t.result || null);
                t.onerror = () => res(null);
            });
        } catch (e) { return null; }
    }
    async function idbPut(val) {
        try {
            const db = await idbOpen();
            db.transaction(STORE, 'readwrite').objectStore(STORE).put(val, KEY);
        } catch (e) { /* IndexedDB indisponível — segue sem cachear */ }
    }
    // Apaga uma cópia em cache do Hub (hoje só a chave antiga, depois do 1º download bom).
    async function idbDel(chave) {
        try {
            const db = await idbOpen();
            db.transaction(STORE, 'readwrite').objectStore(STORE).delete(chave || KEY);
        } catch (e) { }
    }
    // A cópia vale para ESTA conta? (mundo e nick gravados junto). A da chave antiga (sem nick) nunca vale como "fresca".
    const daConta = c => !!(c && c.content && c.world === gd.world && c.nick === NICK_N);

    // Roda o bundle no CONTEXTO DA PÁGINA (as ferramentas são @grant none e usam game_data/DOM direto).
    function executarHub(conteudo) {
        try {
            unsafeWindow.eval(conteudo);
        } catch (e) {
            console.error('[Carregador do Hub] erro ao executar o Hub:', e && e.message);
        }
    }

    function conteudoPareceJS(txt) {
        return txt && txt.trim().length >= 200 && !/^\s*</.test(txt) && /function|=>/.test(txt);
    }

    (async () => {
        let cache = await idbGet();
        // Migração (1.3): a chave antiga é lida UMA vez, só como reserva para VPS fora (nunca pula a rede), e apagada no 1º download
        // bom. Depois disso não existe mais.
        let antiga = null;
        if (!cache) { antiga = await idbGet(KEY_ANTIGA); if (!(antiga && antiga.content && antiga.world === gd.world)) antiga = null; }
        if (cache && !daConta(cache)) cache = null;

        // 1. Cache fresco DESTA conta → usa direto, sem rede.
        if (cache && (Date.now() - cache.ts) < TTL) {
            executarHub(cache.content);
            return;
        }

        function usarCacheVelhoOuDesistir(motivo) {
            const reserva = cache || antiga;
            if (reserva) {
                console.warn('[Carregador do Hub] VPS indisponível (' + motivo + ') — usando cópia em cache.');
                executarHub(reserva.content);
            } else {
                console.warn('[Carregador do Hub] Hub não carregado (' + motivo + ') e sem cache.');
            }
        }

        // 2. Busca o bundle na VPS (o servidor autoriza pela tribo — pacote_tribo, mesma licença dos scripts).
        const url = `${VPS_BASE_URL}/?nick=${nick}&mundo=${mundo}&tribo=&triboId=${tId}&pasta=${PASTA}&arquivo=${encodeURIComponent(ARQUIVO)}`;
        const tk = await tokenDoPainel(2500);
        GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            headers: tk ? { 'X-AP-Tk': tk } : {},
            timeout: 30000,
            onload: async function (resp) {
                /*
                 * 403 = licença negada OU pedido sem token com EXIGIR_TOKEN ligado (o servidor não diferencia).
                 * 1.4: não apaga mais a cópia (apagar fazia o Hub sumir de quem tem licença). Roda a cópia guardada
                 * só se o último download bom tiver menos de RESERVA_403_MS (licença revogada continua parando, com
                 * prazo; com a ofuscação ligada a licença embutida vence antes) e avisa na tela.
                 */
                if (resp.status === 403) {
                    const reserva = cache || antiga;
                    const vale = !!(reserva && reserva.content && Date.now() - (Number(reserva.ts) || 0) < RESERVA_403_MS);
                    avisar403(vale);
                    if (vale) executarHub(reserva.content);
                    return;
                }
                if (resp.status !== 200) { usarCacheVelhoOuDesistir('HTTP ' + resp.status); return; }
                const conteudo = resp.responseText || '';
                if (!conteudoPareceJS(conteudo)) { usarCacheVelhoOuDesistir('resposta não-JS'); return; }
                await idbPut({ content: conteudo, ts: Date.now(), world: gd.world, nick: NICK_N });
                if (antiga) await idbDel(KEY_ANTIGA);
                executarHub(conteudo);
            },
            onerror: function () { usarCacheVelhoOuDesistir('erro de rede'); },
            ontimeout: function () { usarCacheVelhoOuDesistir('timeout'); }
        });
    })();
})();
