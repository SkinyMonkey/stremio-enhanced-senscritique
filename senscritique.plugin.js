/**
 * @name SensCritique Ratings
 * @description Display SensCritique community ratings on movie/series posters with seen status
 * @updateUrl none
 * @version 2.2.0
 * @author Claude & Adrien
 */

(function() {
    'use strict';

    const SENSCRITIQUE_API = 'https://gql.senscritique.com/graphql';
    const CINEMETA_API = 'https://v3-cinemeta.strem.io/meta';
    const FIREBASE_API_KEY = 'AIzaSyDW8Pil_nhRW4Toww5JvUOO5XGgAxHNVMY';

    let cache = {};
    try { cache = JSON.parse(localStorage.getItem('sc_cache3') || '{}'); } catch(e) {}

    function saveCache() {
        try { localStorage.setItem('sc_cache3', JSON.stringify(cache)); } catch(e) {}
    }

    const SEARCH_QUERY = `query($keywords:String!,$universe:String,$limit:Int){
        searchResult(keywords:$keywords,universe:$universe,limit:$limit){
            results{
                products_list{
                    id
                    title
                    original_title
                    rating
                }
            }
        }
    }`;

    const PRODUCT_QUERY = `query($id:Int!){
        product(id:$id){
            id
            date_done
            myRating
        }
    }`;

    const SET_DATE_DONE_MUTATION = `mutation($productId:Int!,$date:String!){setDateDone(productId:$productId,date:$date)}`;

    // ==================== Authentication ====================

    function getRefreshToken() {
        return localStorage.getItem('sc_refresh_token') || null;
    }

    async function getAccessToken() {
        const refreshToken = getRefreshToken();
        if (!refreshToken) return null;

        const expiry = parseInt(localStorage.getItem('sc_token_expiry') || '0');
        const accessToken = localStorage.getItem('sc_access_token');

        if (accessToken && Date.now() < expiry - 60000) {
            return accessToken;
        }

        try {
            const body = new URLSearchParams();
            body.append('grant_type', 'refresh_token');
            body.append('refresh_token', refreshToken);

            const res = await fetch(
                `https://securetoken.googleapis.com/v1/token?key=${FIREBASE_API_KEY}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: body.toString()
                }
            );

            const data = await res.json();
            if (data.id_token) {
                localStorage.setItem('sc_access_token', data.id_token);
                localStorage.setItem('sc_token_expiry', String(Date.now() + (data.expires_in || 3600) * 1000));
                return data.id_token;
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    function isLoggedIn() {
        return !!getRefreshToken();
    }

    // ==================== API Requests ====================

    async function scRequest(query, variables) {
        const res = await fetch(SENSCRITIQUE_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query, variables })
        });
        return res.json();
    }

    async function scAuthRequest(query, variables) {
        const token = await getAccessToken();
        if (!token) return null;

        try {
            const res = await fetch(SENSCRITIQUE_API, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': token
                },
                body: JSON.stringify({ query, variables })
            });
            if (!res.ok) return null;
            return res.json();
        } catch (e) {
            return null;
        }
    }

    // ==================== Data Functions ====================

    async function getTitleFromIMDB(imdbId, type) {
        const cacheKey = 'title:' + imdbId;
        if (cache[cacheKey]) return cache[cacheKey];

        try {
            const url = `${CINEMETA_API}/${type}/${imdbId}.json`;
            const res = await fetch(url);
            const data = await res.json();
            const title = data?.meta?.name || null;
            if (title) {
                cache[cacheKey] = title;
                saveCache();
            }
            return title;
        } catch(e) {
            return null;
        }
    }

    async function getRatingAndId(title, type, imdbId) {
        const ratingKey = 'rating:' + type + ':' + title.toLowerCase();
        const idKey = 'scid:' + imdbId;

        if (cache[ratingKey] !== undefined && cache[idKey]) {
            return { rating: cache[ratingKey], scId: cache[idKey] };
        }

        try {
            const universe = type === 'series' ? 'tvshow' : 'movie';
            const d = await scRequest(SEARCH_QUERY, { keywords: title, universe, limit: 15 });
            const products = d?.data?.searchResult?.results?.flatMap(x => x.products_list || []) || [];

            const tl = title.toLowerCase();
            const match = products.find(p => {
                const t1 = (p.title || '').toLowerCase();
                const t2 = (p.original_title || '').toLowerCase();
                return t1 === tl || t2 === tl || t1.includes(tl) || t2.includes(tl) || tl.includes(t1) || tl.includes(t2);
            });

            if (match) {
                cache[ratingKey] = match.rating || null;
                cache[idKey] = match.id;
                saveCache();
                return { rating: match.rating, scId: match.id };
            }

            cache[ratingKey] = null;
            saveCache();
            return { rating: null, scId: null };
        } catch(e) {
            return { rating: null, scId: null };
        }
    }

    async function getUserInfo(scId) {
        if (!isLoggedIn() || !scId) return null;

        const cacheKey = 'userinfo:' + scId;
        if (cache[cacheKey] && cache[cacheKey].ts > Date.now() - 300000) {
            return cache[cacheKey].data;
        }

        try {
            const d = await scAuthRequest(PRODUCT_QUERY, { id: scId });
            if (!d) return null;

            const product = d?.data?.product;
            const dateDone = product?.date_done;
            const isDone = (dateDone && dateDone !== '0000-00-00') || (product?.myRating != null);
            const userInfo = {
                isDone: isDone,
                dateDone: dateDone,
                myRating: product?.myRating
            };
            cache[cacheKey] = { data: userInfo, ts: Date.now() };
            saveCache();
            return userInfo;
        } catch(e) {
            return null;
        }
    }

    async function markAsSeen(scId) {
        if (!isLoggedIn() || !scId) return false;
        try {
            const today = new Date().toISOString().split('T')[0];
            const d = await scAuthRequest(SET_DATE_DONE_MUTATION, { productId: parseInt(scId), date: today });
            delete cache['userinfo:' + scId];
            saveCache();
            return d?.data?.setDateDone === true;
        } catch(e) {
            return false;
        }
    }

    async function markAsUnseen(scId) {
        if (!isLoggedIn() || !scId) return false;
        try {
            const d = await scAuthRequest(SET_DATE_DONE_MUTATION, { productId: parseInt(scId), date: '' });
            delete cache['userinfo:' + scId];
            saveCache();
            return d?.data?.setDateDone === true;
        } catch(e) {
            return false;
        }
    }

    // ==================== UI Functions ====================

    function addBadge(container, rating, isDone, scId) {
        if (container.querySelector('.sc-badge')) return;

        const b = document.createElement('div');
        b.className = 'sc-badge';

        const bgColor = rating >= 7 ? '#2ecc71' : rating >= 5.5 ? '#f39c12' : '#e74c3c';
        const seenIndicator = isDone ? ' \u2713' : '';

        b.style.cssText = `
            position: absolute;
            top: 4px;
            right: 4px;
            background: ${bgColor};
            color: #fff;
            padding: 2px 6px;
            border-radius: 3px;
            font: bold 11px Arial;
            z-index: 9999;
            box-shadow: 0 1px 3px rgba(0,0,0,0.5);
            cursor: ${isLoggedIn() ? 'pointer' : 'default'};
            user-select: none;
        `;
        b.textContent = 'SC ' + rating.toFixed(1) + seenIndicator;
        b.dataset.scId = scId;
        b.dataset.isDone = isDone ? '1' : '0';

        if (isLoggedIn() && scId) {
            b.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();

                const currentlyDone = b.dataset.isDone === '1';
                b.textContent = 'SC ...';

                let success;
                if (currentlyDone) {
                    success = await markAsUnseen(scId);
                } else {
                    success = await markAsSeen(scId);
                }

                if (success) {
                    const newDone = !currentlyDone;
                    b.dataset.isDone = newDone ? '1' : '0';
                    b.textContent = 'SC ' + rating.toFixed(1) + (newDone ? ' \u2713' : '');
                } else {
                    b.textContent = 'SC ' + rating.toFixed(1) + (currentlyDone ? ' \u2713' : '');
                }
            });
        }

        const style = getComputedStyle(container);
        if (style.position === 'static') container.style.position = 'relative';

        container.appendChild(b);
    }

    // ==================== Settings UI ====================

    function createSettingsButton() {
        if (document.getElementById('sc-settings-btn')) return;

        const btn = document.createElement('button');
        btn.id = 'sc-settings-btn';
        btn.textContent = isLoggedIn() ? 'SC \u2713' : 'SC Login';
        btn.style.cssText = `
            position: fixed;
            top: 10px;
            right: 10px;
            z-index: 10000;
            background: ${isLoggedIn() ? '#2ecc71' : '#667eea'};
            color: white;
            border: none;
            padding: 8px 12px;
            border-radius: 6px;
            font: bold 12px Arial;
            cursor: pointer;
            box-shadow: 0 2px 8px rgba(0,0,0,0.3);
        `;

        btn.onclick = showSettingsModal;
        document.body.appendChild(btn);
    }

    function showSettingsModal() {
        const existing = document.getElementById('sc-settings-modal');
        if (existing) existing.remove();

        const modal = document.createElement('div');
        modal.id = 'sc-settings-modal';
        modal.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: rgba(0,0,0,0.8);
            z-index: 10001;
            display: flex;
            align-items: center;
            justify-content: center;
        `;

        const content = document.createElement('div');
        content.style.cssText = `
            background: #1a1a2e;
            padding: 24px;
            border-radius: 12px;
            max-width: 500px;
            width: 90%;
            color: white;
            font-family: Arial, sans-serif;
        `;

        const currentToken = localStorage.getItem('sc_refresh_token') || '';
        const isLogged = isLoggedIn();

        content.innerHTML = `
            <h2 style="margin: 0 0 16px 0; font-size: 18px;">SensCritique Settings</h2>
            <p style="margin: 0 0 12px 0; font-size: 13px; color: #aaa;">
                Status: <strong style="color: ${isLogged ? '#2ecc71' : '#e74c3c'}">${isLogged ? 'Logged in' : 'Not logged in'}</strong>
            </p>
            <p style="margin: 0 0 8px 0; font-size: 12px; color: #888;">
                To login, paste your refresh token from senscritique.com:<br>
                DevTools → Application → Local Storage → firebase:authUser:... → copy "refreshToken" value
            </p>
            <textarea id="sc-token-input" placeholder="Paste refresh token here..." style="
                width: 100%;
                height: 80px;
                margin: 8px 0;
                padding: 8px;
                border: 1px solid #333;
                border-radius: 6px;
                background: #0f0f1a;
                color: white;
                font-size: 11px;
                resize: none;
            ">${currentToken}</textarea>
            <div style="display: flex; gap: 8px; margin-top: 12px;">
                <button id="sc-save-btn" style="
                    flex: 1;
                    padding: 10px;
                    background: #667eea;
                    color: white;
                    border: none;
                    border-radius: 6px;
                    cursor: pointer;
                    font-weight: bold;
                ">Save</button>
                <button id="sc-logout-btn" style="
                    padding: 10px 16px;
                    background: #e74c3c;
                    color: white;
                    border: none;
                    border-radius: 6px;
                    cursor: pointer;
                    font-weight: bold;
                ">Logout</button>
                <button id="sc-close-btn" style="
                    padding: 10px 16px;
                    background: #333;
                    color: white;
                    border: none;
                    border-radius: 6px;
                    cursor: pointer;
                ">Close</button>
            </div>
        `;

        modal.appendChild(content);
        document.body.appendChild(modal);

        document.getElementById('sc-save-btn').onclick = () => {
            const token = document.getElementById('sc-token-input').value.trim();
            if (token) {
                localStorage.setItem('sc_refresh_token', token);
                localStorage.removeItem('sc_access_token');
                localStorage.removeItem('sc_token_expiry');
                Object.keys(cache).filter(k => k.startsWith('userinfo:')).forEach(k => delete cache[k]);
                saveCache();
                alert('Token saved! Refreshing...');
                location.reload();
            }
        };

        document.getElementById('sc-logout-btn').onclick = () => {
            localStorage.removeItem('sc_refresh_token');
            localStorage.removeItem('sc_access_token');
            localStorage.removeItem('sc_token_expiry');
            Object.keys(cache).filter(k => k.startsWith('userinfo:')).forEach(k => delete cache[k]);
            saveCache();
            alert('Logged out!');
            location.reload();
        };

        document.getElementById('sc-close-btn').onclick = () => modal.remove();
        modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
    }

    // ==================== Main Processing ====================

    async function processLink(link) {
        if (link.dataset.scDone) return;
        link.dataset.scDone = '1';

        const href = link.getAttribute('href') || '';
        const match = href.match(/\/detail\/(movie|series)\/(tt\d+)/);
        if (!match) return;

        const type = match[1];
        const imdbId = match[2];

        const title = await getTitleFromIMDB(imdbId, type);
        if (!title) return;

        const { rating, scId } = await getRatingAndId(title, type, imdbId);
        if (rating === null) return;

        let isDone = false;
        if (isLoggedIn() && scId) {
            const userInfo = await getUserInfo(scId);
            isDone = userInfo?.isDone || false;
        }

        const poster = link.querySelector('[class*="poster-container"]') ||
                      link.querySelector('[class*="poster"]') ||
                      link.querySelector('img')?.parentElement ||
                      link;

        addBadge(poster, rating, isDone, scId);
    }

    async function scan() {
        const links = document.querySelectorAll('a[href*="/detail/"]');
        for (const link of links) {
            if (!link.dataset.scDone) {
                await processLink(link);
            }
        }
    }

    let timer = null;
    function scheduleScan() {
        if (timer) clearTimeout(timer);
        timer = setTimeout(scan, 500);
    }

    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('hashchange', () => setTimeout(scan, 1000));

    setTimeout(() => {
        createSettingsButton();
        scan();
    }, 2000);
})();
