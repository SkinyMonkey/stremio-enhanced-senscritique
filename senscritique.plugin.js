/**
 * @name SensCritique Ratings
 * @description Display SensCritique community ratings on movie/series posters
 * @updateUrl none
 * @version 3.0.0
 * @author Claude & Adrien
 */

(function() {
    'use strict';

    const SENSCRITIQUE_API = 'https://gql.senscritique.com/graphql';
    const CINEMETA_API = 'https://v3-cinemeta.strem.io/meta';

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

    async function scRequest(query, variables) {
        const res = await fetch(SENSCRITIQUE_API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query, variables })
        });
        return res.json();
    }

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

    async function getRating(title, type) {
        const ratingKey = 'rating:' + type + ':' + title.toLowerCase();

        if (cache[ratingKey] !== undefined) {
            return cache[ratingKey];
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
                saveCache();
                return match.rating;
            }

            cache[ratingKey] = null;
            saveCache();
            return null;
        } catch(e) {
            return null;
        }
    }

    function addBadge(container, rating) {
        if (container.querySelector('.sc-badge')) return;

        const b = document.createElement('div');
        b.className = 'sc-badge';

        const bgColor = rating >= 7 ? '#2ecc71' : rating >= 5.5 ? '#f39c12' : '#e74c3c';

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
            user-select: none;
        `;
        b.textContent = 'SC ' + rating.toFixed(1);

        const style = getComputedStyle(container);
        if (style.position === 'static') container.style.position = 'relative';

        container.appendChild(b);
    }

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

        const rating = await getRating(title, type);
        if (rating === null) return;

        const poster = link.querySelector('[class*="poster-container"]') ||
                      link.querySelector('[class*="poster"]') ||
                      link.querySelector('img')?.parentElement ||
                      link;

        addBadge(poster, rating);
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

    setTimeout(scan, 2000);
})();
