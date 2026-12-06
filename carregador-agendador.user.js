// ==UserScript==
// @name         Carregador do Agendador APOSENTADOS
// @namespace    tw-agendador-loader-aposentados
// @version      1.3
// @note         1.3: melhorias: manda o token do painel aberto (X-AP-Tk) e o 403 não apaga mais a cópia guardada.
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
    // ligado e o painel não respondeu): apagar faria o Agendador sumir de quem tem licença. Agora roda a cópia guardada
    // (se tiver menos de RESERVA_403_MS desde o último download bom) e avisa na tela. Licença revogada continua parando: a
    // cópia vence em RESERVA_403_MS e, com a ofuscação ligada, a licença embutida nela vence antes disso.
    const RESERVA_403_MS = 7 * 24 * 60 * 60 * 1000;
    function avisar403(temCopia) {
        const msg = 'Carregador do Agendador: o servidor recusou (403). Abra ou atualize o painel APOSENTADOS nesta página' +
            ' (é ele que libera o acesso dos carregadores) ou confira a licença.' + (temCopia ? ' Usando a cópia guardada.' : ' Sem cópia guardada: não carregou.');
        console.warn('[Carregador do Agendador] ' + msg);
        try {
            const k = 'ap_carregador_403_agendador';
            const ult = Number(sessionStorage.getItem(k) || 0);
            if (Date.now() - ult < 30 * 60 * 1000) return;               // na tela, no máximo 1 vez a cada 30 min por aba
            sessionStorage.setItem(k, String(Date.now()));
        } catch (e) { }
        try { if (unsafeWindow.UI && typeof unsafeWindow.UI.ErrorMessage === 'function') unsafeWindow.UI.ErrorMessage(msg, 10000); } catch (e) { }
    }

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
        // bom ou no 404. Depois disso não existe mais.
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
        const tk = await tokenDoPainel(2500);
        GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            headers: tk ? { 'X-AP-Tk': tk } : {},
            timeout: 30000,
            onload: async function (resp) {
                // 404 = arquivo apagado da VPS (Agendador desligado): apaga o cache e não roda.
                if (resp.status === 404) {
                    await idbDel();
                    await idbDel(KEY_ANTIGA);
                    console.warn('[Carregador do Agendador] indisponível (HTTP 404) — não será carregado.');
                    return;
                }
                // 403: NÃO apaga (ver RESERVA_403_MS). Roda a cópia guardada se ela não for velha demais e avisa.
                if (resp.status === 403) {
                    const reserva = cache || antiga;
                    const vale = !!(reserva && reserva.content && Date.now() - (Number(reserva.ts) || 0) < RESERVA_403_MS);
                    avisar403(vale);
                    if (vale) executar(reserva.content);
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
