// ==UserScript==
// @name         Carregador do Hub APOSENTADOS
// @namespace    tw-hub-loader-aposentados
// @version      1.3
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
    // Apaga a cópia em cache do Hub. Chamada quando a VPS responde 403 (licença negada): sem isto o
    // Hub cacheado seguiria rodando nesta máquina depois de a licença cair.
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
        // bom ou no 403. Depois disso não existe mais.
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
        GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            timeout: 30000,
            onload: async function (resp) {
                /*
                 * ⚠️ 403 É LICENÇA NEGADA, NÃO É 'VPS FORA DO AR'.
                 *
                 * Todo status != 200 caía no cache velho — e o fallback nem tem idade máxima. Então
                 * tribo que perdeu a licença (ou venceu a validade) continuava rodando a suíte
                 * inteira do Hub naquela máquina, indefinidamente. Decisão do dono: só funciona com
                 * licença. 403 apaga o cache e não executa nada.
                 */
                if (resp.status === 403) {
                    await idbDel();
                    await idbDel(KEY_ANTIGA);
                    console.warn('[Hub] licença negada pela VPS (403) — Hub não será carregado.');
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
