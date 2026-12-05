// ==UserScript==
// @name         Carregador do Agendador APOSENTADOS
// @namespace    tw-agendador-loader-aposentados
// @version      1.2
// @description  Liga o Agendador de Ataques puxando o código da VPS (pasta extra). Para remover o Agendador de todo mundo, basta apagar o arquivo na VPS. Instale à parte do Gerenciador.
// @author       APOSENTADOS
// @match        *://*.tribalwars.com.br/game.php*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_openInTab
// @grant        unsafeWindow
// @connect      aposentados.centraltw.com.br
// @run-at       document-idle
// ==/UserScript==
(function () {
    'use strict';

    const VPS_BASE_URL = 'https://aposentados.centraltw.com.br';
    const PASTA = 'extra';
    const ARQUIVO = 'Agendador-de-ataques.js';
    const TTL = 10 * 60 * 1000; // 10 min: pega versão nova rápido, mas não baixa 400 KB a cada página
    const DB_NAME = 'tw_agendador_loader';
    const STORE = 'codigo';
    const KEY_ANTIGA = 'agendador';   // até a 1.1: uma cópia só por navegador (de qualquer conta)

    let gd = null;
    try { gd = unsafeWindow.game_data || null; } catch (e) { gd = null; }
    if (!gd || !gd.player || !gd.world) return;

    const triboId = gd.player.ally;
    const nick = encodeURIComponent(gd.player.name || '');
    const mundo = encodeURIComponent(gd.world || '');
    const tId = encodeURIComponent(triboId && String(triboId) !== '0' ? triboId : '');
    // 1.2: a cópia é POR CONTA. Com a licença embutida pela VPS, o Agendador baixado para uma conta só roda nela; com uma cópia só, duas
    // contas no mesmo mundo e navegador rodavam (por até 10 min, sem ir à rede) a cópia da outra e a guarda barrava.
    const NICK_N = String(gd.player.name || '').normalize('NFC').replace(/\s/g, '').toLowerCase();
    const KEY = 'agendador|' + gd.world + '|' + NICK_N;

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
        try { const db = await idbOpen(); db.transaction(STORE, 'readwrite').objectStore(STORE).put(val, KEY); } catch (e) { }
    }
    async function idbDel(chave) {
        try { const db = await idbOpen(); db.transaction(STORE, 'readwrite').objectStore(STORE).delete(chave || KEY); } catch (e) { }
    }
    // A cópia vale para ESTA conta? (mundo e nick gravados junto). A da chave antiga (sem nick) nunca vale como "fresca".
    const daConta = c => !!(c && c.content && c.world === gd.world && c.nick === NICK_N);

    // Roda dentro do sandbox do Tampermonkey: GM_* e unsafeWindow chegam como o Agendador espera.
    function executar(codigo) {
        try {
            new Function('GM_getValue', 'GM_setValue', 'GM_openInTab', 'unsafeWindow', codigo)(GM_getValue, GM_setValue, GM_openInTab, unsafeWindow);
        } catch (e) {
            console.error('[Carregador do Agendador] erro ao executar o Agendador:', e && e.message);
        }
    }

    const pareceJS = txt => txt && txt.trim().length >= 200 && !/^\s*</.test(txt) && /function|=>/.test(txt);

    (async () => {
        let cache = await idbGet();
        // Migração (1.2): a chave antiga é lida UMA vez, só como reserva para VPS fora (nunca pula a rede), e apagada no 1º download
        // bom, no 403 ou no 404. Depois disso não existe mais.
        let antiga = null;
        if (!cache) { antiga = await idbGet(KEY_ANTIGA); if (!(antiga && antiga.content && antiga.world === gd.world)) antiga = null; }
        if (cache && !daConta(cache)) cache = null;
        if (cache && (Date.now() - cache.ts) < TTL) {
            executar(cache.content);
            return;
        }

        function cacheVelhoOuDesistir(motivo) {
            const reserva = cache || antiga;
            if (reserva) {
                console.warn('[Carregador do Agendador] VPS indisponível (' + motivo + ') — usando cópia em cache.');
                executar(reserva.content);
            } else {
                console.warn('[Carregador do Agendador] não carregado (' + motivo + ') e sem cache.');
            }
        }

        const url = `${VPS_BASE_URL}/?nick=${nick}&mundo=${mundo}&tribo=&triboId=${tId}&pasta=${PASTA}&arquivo=${encodeURIComponent(ARQUIVO)}`;
        GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            timeout: 30000,
            onload: async function (resp) {
                // 403 = sem licença; 404 = arquivo apagado da VPS (Agendador desligado). Nos dois, apaga o cache e não roda.
                if (resp.status === 403 || resp.status === 404) {
                    await idbDel();
                    await idbDel(KEY_ANTIGA);
                    console.warn('[Carregador do Agendador] indisponível (HTTP ' + resp.status + ') — não será carregado.');
                    return;
                }
                if (resp.status !== 200) { cacheVelhoOuDesistir('HTTP ' + resp.status); return; }
                const conteudo = resp.responseText || '';
                if (!pareceJS(conteudo)) { cacheVelhoOuDesistir('resposta não-JS'); return; }
                await idbPut({ content: conteudo, ts: Date.now(), world: gd.world, nick: NICK_N });
                if (antiga) await idbDel(KEY_ANTIGA);
                executar(conteudo);
            },
            onerror: function () { cacheVelhoOuDesistir('erro de rede'); },
            ontimeout: function () { cacheVelhoOuDesistir('timeout'); }
        });
    })();
})();
