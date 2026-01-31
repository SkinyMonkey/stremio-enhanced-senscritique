/**
 * @name SensCritique Ratings
 * @description Display SensCritique community ratings on movie/series posters with seen status
 * @updateUrl none
 * @version 2.1.0
 * @author Claude & Adrien
 */

(function() {
    'use strict';

    console.log('[SC] Plugin starting v2.1.0');

    const SENSCRITIQUE_API = 'https://gql.senscritique.com/graphql';
    const CINEMETA_API = 'https://v3-cinemeta.strem.io/meta';
    const FIREBASE_API_KEY = 'AIzaSyDW8Pil_nhRW4Toww5JvUOO5XGgAxHNVMY';

    let cache = {};
    try { cache = JSON.parse(localStorage.getItem('sc_cache3') || '{}'); } catch(e) {}

    function saveCache() {
        try { localStorage.setItem('sc_cache3', JSON.stringify(cache)); } catch(e) {}
    }

    // Updated query to include product ID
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

    // Query to get user info for a product (requires auth)
    // Note: date_done is on Product directly, not inside userInfos
    const PRODUCT_QUERY = `query($id:Int!){
        product(id:$id){
            id
            date_done
            myRating
        }
    }`;

    // Mutations - setDateDone requires productId and date (YYYY-MM-DD format)
    const SET_DATE_DONE_MUTATION = `mutation($productId:Int!,$date:String!){setDateDone(productId:$productId,date:$date)}`;
    const UNSET_PROGRESSION_MUTATION = `mutation($productId:Int!){unsetTvShowProgression(productId:$productId)}`;

    // ==================== Authentication ====================

    function getRefreshToken() {
        return localStorage.getItem('sc_refresh_token') || null;
    }

    async function getAccessToken() {
        const refreshToken = getRefreshToken();
        if (!refreshToken) {
            console.log('[SC] No refresh token found in localStorage');
            return null;
        }
        console.log('[SC] Refresh token found:', refreshToken.substring(0, 30) + '...');

        const expiry = parseInt(localStorage.getItem('sc_token_expiry') || '0');
        const accessToken = localStorage.getItem('sc_access_token');

        // Return cached token if still valid (with 1 min buffer)
        if (accessToken && Date.now() < expiry - 60000) {
            console.log('[SC] Using cached access token, expires in', Math.round((expiry - Date.now()) / 1000), 'seconds');
            return accessToken;
        }

        // Refresh the token
        try {
            console.log('[SC] Refreshing access token...');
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

            console.log('[SC] Token refresh response status:', res.status);
            const data = await res.json();
            console.log('[SC] Token refresh response keys:', Object.keys(data));

            if (data.id_token) {
                localStorage.setItem('sc_access_token', data.id_token);
                localStorage.setItem('sc_token_expiry', String(Date.now() + (data.expires_in || 3600) * 1000));
                console.log('[SC] Token refreshed successfully, length:', data.id_token.length);
                return data.id_token;
            } else {
                console.log('[SC] Token refresh failed:', JSON.stringify(data));
                return null;
            }
        } catch (e) {
            console.log('[SC] Token refresh error:', e);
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
        if (!token) {
            console.log('[SC] Auth request failed: no token');
            return null;
        }

        console.log('[SC] Auth request with token:', token.substring(0, 50) + '...');
        console.log('[SC] Query:', query.substring(0, 100));
        console.log('[SC] Variables:', JSON.stringify(variables));

        // Use Authorization header (no Bearer prefix) - this is how SensCritique expects it
        try {
            const res = await fetch(SENSCRITIQUE_API, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': token
                },
                body: JSON.stringify({ query, variables })
            });

            console.log('[SC] Response status:', res.status);

            if (!res.ok) {
                const text = await res.text();
                console.log('[SC] Error response:', text);
                return null;
            }

            const json = await res.json();
            console.log('[SC] Response data:', JSON.stringify(json).substring(0, 200));
            return json;
        } catch (e) {
            console.log('[SC] Fetch error:', e);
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
            console.log('[SC] Cinemeta:', imdbId, '->', title);
            return title;
        } catch(e) {
            console.log('[SC] Cinemeta error:', e);
            return null;
        }
    }

    async function getRatingAndId(title, type, imdbId) {
        const ratingKey = 'rating:' + type + ':' + title.toLowerCase();
        const idKey = 'scid:' + imdbId;

        // Return from cache if available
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
                console.log('[SC] SensCritique:', title, '-> rating:', match.rating, 'id:', match.id);
                return { rating: match.rating, scId: match.id };
            }

            cache[ratingKey] = null;
            saveCache();
            return { rating: null, scId: null };
        } catch(e) {
            console.log('[SC] API error:', e);
            return { rating: null, scId: null };
        }
    }

    async function getUserInfo(scId) {
        console.log('[SC] getUserInfo called for scId:', scId, 'isLoggedIn:', isLoggedIn());
        if (!isLoggedIn() || !scId) return null;

        const cacheKey = 'userinfo:' + scId;
        // Don't cache user info for long - check fresh each time or use short TTL
        if (cache[cacheKey] && cache[cacheKey].ts > Date.now() - 300000) {
            console.log('[SC] Returning cached user info for', scId);
            return cache[cacheKey].data;
        }

        try {
            console.log('[SC] Fetching user info for scId:', scId);
            const d = await scAuthRequest(PRODUCT_QUERY, { id: scId });

            if (!d) {
                console.log('[SC] No response from auth request for', scId);
                return null;
            }

            console.log('[SC] Raw response for', scId, ':', JSON.stringify(d));

            const product = d?.data?.product;
            // date_done is null if not seen, "0000-00-00" if explicitly unset, or a date string if seen
            const dateDone = product?.date_done;
            const isDone = dateDone && dateDone !== '0000-00-00' && dateDone !== null;
            const userInfo = {
                isDone: isDone,
                dateDone: dateDone,
                myRating: product?.myRating
            };
            cache[cacheKey] = { data: userInfo, ts: Date.now() };
            saveCache();
            console.log('[SC] User info for', scId, ':', userInfo);
            return userInfo;
        } catch(e) {
            console.log('[SC] User info error:', e);
            return null;
        }
    }

    async function markAsSeen(scId) {
        console.log('[SC] markAsSeen called for:', scId);
        if (!isLoggedIn() || !scId) {
            console.log('[SC] markAsSeen: not logged in or no scId');
            return false;
        }
        try {
            // Format today's date as YYYY-MM-DD
            const today = new Date().toISOString().split('T')[0];
            console.log('[SC] markAsSeen: calling mutation with date:', today, 'productId:', scId, 'type:', typeof scId);
            const d = await scAuthRequest(SET_DATE_DONE_MUTATION, { productId: parseInt(scId), date: today });
            console.log('[SC] Marked as seen response:', JSON.stringify(d));
            // Invalidate cache
            delete cache['userinfo:' + scId];
            saveCache();
            return d?.data?.setDateDone === true;
        } catch(e) {
            console.log('[SC] Mark seen error:', e);
            return false;
        }
    }

    async function markAsUnseen(scId) {
        console.log('[SC] markAsUnseen called for:', scId);
        if (!isLoggedIn() || !scId) {
            console.log('[SC] markAsUnseen: not logged in or no scId');
            return false;
        }
        try {
            console.log('[SC] markAsUnseen: calling mutation with productId:', scId, 'type:', typeof scId);
            const d = await scAuthRequest(SET_DATE_DONE_MUTATION, { productId: parseInt(scId), date: '' });
            console.log('[SC] Marked as unseen response:', JSON.stringify(d));
            // Invalidate cache
            delete cache['userinfo:' + scId];
            saveCache();
            return d?.data?.setDateDone === true;
        } catch(e) {
            console.log('[SC] Mark unseen error:', e);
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

        // Click to toggle seen status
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
        // Remove existing modal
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

        // Event handlers
        document.getElementById('sc-save-btn').onclick = () => {
            const token = document.getElementById('sc-token-input').value.trim();
            if (token) {
                localStorage.setItem('sc_refresh_token', token);
                localStorage.removeItem('sc_access_token');
                localStorage.removeItem('sc_token_expiry');
                // Clear user info cache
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

        console.log('[SC] Processing:', imdbId, type);

        // Get title from Cinemeta
        const title = await getTitleFromIMDB(imdbId, type);
        if (!title) {
            console.log('[SC] No title found for:', imdbId);
            return;
        }

        // Get rating and SC product ID
        const { rating, scId } = await getRatingAndId(title, type, imdbId);
        if (rating === null) return;

        // Get user info (seen status) if logged in
        let isDone = false;
        if (isLoggedIn() && scId) {
            const userInfo = await getUserInfo(scId);
            isDone = userInfo?.isDone || false;
        }

        // Find poster container
        const poster = link.querySelector('[class*="poster-container"]') ||
                      link.querySelector('[class*="poster"]') ||
                      link.querySelector('img')?.parentElement ||
                      link;

        addBadge(poster, rating, isDone, scId);
        console.log('[SC] Badge added:', title, rating, 'seen:', isDone);
    }

    async function scan() {
        const links = document.querySelectorAll('a[href*="/detail/"]');
        console.log('[SC] Scanning', links.length, 'links');

        for (const link of links) {
            if (!link.dataset.scDone) {
                await processLink(link);
            }
        }
    }

    // Debounced scan
    let timer = null;
    function scheduleScan() {
        if (timer) clearTimeout(timer);
        timer = setTimeout(scan, 500);
    }

    // Observe DOM changes
    new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });

    // Navigation
    window.addEventListener('hashchange', () => setTimeout(scan, 1000));

    // Initial setup
    setTimeout(() => {
        createSettingsButton();
        scan();
    }, 2000);

    console.log('[SC] Plugin loaded v2.1.0');
})();
