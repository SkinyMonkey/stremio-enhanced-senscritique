/**
 * @name SensCritique Ratings
 * @description Display SensCritique community ratings on movie/series posters
 * @updateUrl none
 * @version 1.7.0
 * @author Claude & Adrien
 */

(function() {
    'use strict';

    console.log('[SC] Plugin starting v1.7.0');

    const SENSCRITIQUE_API = 'https://gql.senscritique.com/graphql';
    const CINEMETA_API = 'https://v3-cinemeta.strem.io/meta';

    let cache = {};
    try { cache = JSON.parse(localStorage.getItem('sc_cache2') || '{}'); } catch(e) {}

    function saveCache() {
        try { localStorage.setItem('sc_cache2', JSON.stringify(cache)); } catch(e) {}
    }

    const QUERY = `query($keywords:String!,$universe:String,$limit:Int){searchResult(keywords:$keywords,universe:$universe,limit:$limit){results{products_list{title,original_title,rating}}}}`;

    // Get title from Cinemeta using IMDB ID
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

    async function getRating(title, type) {
        const k = 'rating:' + type + ':' + title.toLowerCase();
        if (cache[k] !== undefined) return cache[k];

        try {
            const universe = type === 'series' ? 'tvshow' : 'movie';
            const res = await fetch(SENSCRITIQUE_API, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({query: QUERY, variables: {keywords: title, universe, limit: 15}})
            });

            const d = await res.json();
            const products = d?.data?.searchResult?.results?.flatMap(x => x.products_list || []) || [];

            const tl = title.toLowerCase();
            const match = products.find(p => {
                const t1 = (p.title || '').toLowerCase();
                const t2 = (p.original_title || '').toLowerCase();
                return t1 === tl || t2 === tl || t1.includes(tl) || t2.includes(tl) || tl.includes(t1) || tl.includes(t2);
            });

            cache[k] = match?.rating || null;
            saveCache();
            console.log('[SC] SensCritique:', title, '->', cache[k]);
            return cache[k];
        } catch(e) {
            console.log('[SC] API error:', e);
            return null;
        }
    }

    function addBadge(container, rating) {
        if (container.querySelector('.sc-badge')) return;
        const b = document.createElement('div');
        b.className = 'sc-badge';
        b.style.cssText = 'position:absolute;top:4px;right:4px;background:' + (rating >= 7 ? '#2ecc71' : rating >= 5.5 ? '#f39c12' : '#e74c3c') + ';color:#fff;padding:2px 6px;border-radius:3px;font:bold 11px Arial;z-index:9999;box-shadow:0 1px 3px rgba(0,0,0,0.5);';
        b.textContent = 'SC ' + rating.toFixed(1);

        const style = getComputedStyle(container);
        if (style.position === 'static') container.style.position = 'relative';

        container.appendChild(b);
    }

    async function processLink(link) {
        if (link.dataset.scDone) return;
        link.dataset.scDone = '1';

        const href = link.getAttribute('href') || '';

        // Extract type and IMDB ID from URL
        // Format: #/detail/movie/tt12345678 or #/detail/movie/tt12345678/something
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

        // Get rating from SensCritique
        const rating = await getRating(title, type);
        if (rating === null) return;

        // Find poster container
        const poster = link.querySelector('[class*="poster-container"]') ||
                      link.querySelector('[class*="poster"]') ||
                      link.querySelector('img')?.parentElement ||
                      link;

        addBadge(poster, rating);
        console.log('[SC] Badge added:', title, rating);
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

    // Initial scan
    setTimeout(scan, 2000);

    console.log('[SC] Plugin loaded v1.7.0');
})();
