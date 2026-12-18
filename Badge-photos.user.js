// ==UserScript==
// @name         Badge photos
// @namespace    http://tampermonkey.net/
// @version      1.04
// @author       aolenche
// @description  Replaces the employee QR code with the employee badge photo in FCResearch.
// @match        *://fcresearch-eu.aka.amazon.com/*
// @match        *://qi-fcresearch-eu.corp.amazon.com/*
// @match        https://qifcr.eu.aftx.amazonoperations.app/*
// @icon         https://drive-render.corp.amazon.com/view/aolenche@/Icons/Badge_photos.png
// @updateURL    https://raw.githubusercontent.com/MarseleXXL/tampermonkey-scripts/main/Badge-photos.user.js
// @downloadURL  https://raw.githubusercontent.com/MarseleXXL/tampermonkey-scripts/main/Badge-photos.user.js
// @grant        none
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    const EMPLOYEE_SECTION_SELECTOR = '[data-section-type="employee"]';
    const EMPLOYEE_TABLE_SELECTOR = 'table.a-keyvalue[data-row-id]';
    const EMPLOYEE_PHOTO_SELECTOR = '.a-column.a-span4 img';
    const PHOTO_URL = 'https://badgephotos.corp.amazon.com/?uid=';
    const HISTORY_HEADERS = new Map([
        ['table-inventory-history', 'inventory-history-person'],
        ['table-container-history', 'container-history-moved-by']
    ]);
    const HISTORY_SELECTOR = '#table-inventory-history, #table-container-history';
    const PREVIEW_SIZE = 152;
    const CURSOR_GAP = 45;
    const VIEWPORT_MARGIN = 8;
    const pendingSections = new Set();
    const photoCache = new Map();
    let flushScheduled = false;
    let preloadScheduled = false;
    let activeLink = null;
    let activeLogin = '';
    let previewHost = null;
    let previewImage = null;
    let previewStatus = null;
    let previewPointer = null;

    function getHistoryLogin(node) {
        const link = node?.closest?.('a[href]');
        const cell = link?.closest('td');
        const table = cell?.closest('table');
        const headerId = HISTORY_HEADERS.get(table?.id);
        if (!headerId) return null;

        const header = table.tHead?.querySelector(`[id="${headerId}"]`);
        if (!header || cell.cellIndex !== header.cellIndex) return null;

        const login = link.textContent.trim();
        if (!/^[a-z][a-z0-9._-]*$/i.test(login)) return null;

        const url = new URL(link.href, location.href);
        if (url.origin !== location.origin || url.searchParams.get('s') !== login) return null;

        return { link, login };
    }

    function hidePreview() {
        activeLink = null;
        activeLogin = '';
        previewPointer = null;
        if (previewHost) previewHost.style.display = 'none';
    }

    function renderCachedPhoto(entry) {
        if (previewImage !== entry.image || activeLogin !== entry.login) return;

        entry.image.hidden = entry.state !== 'ready';
        previewStatus.hidden = entry.state === 'ready';
        previewStatus.textContent = entry.state === 'error' ? 'Фото недоступне' : '…';
    }

    function getCachedPhoto(login) {
        if (photoCache.has(login)) return photoCache.get(login);

        const image = document.createElement('img');
        const entry = { login, image, state: 'loading', retries: 0 };
        photoCache.set(login, entry);
        image.alt = `Employee photo: ${login}`;
        image.loading = 'eager';
        image.decoding = 'async';

        image.addEventListener('load', async () => {
            const loadedSource = image.src;
            try {
                await image.decode();
            } catch {}

            if (entry.state !== 'loading' || image.src !== loadedSource) return;
            entry.state = 'ready';
            renderCachedPhoto(entry);
        });

        image.addEventListener('error', () => {
            if (entry.state !== 'loading') return;
            if (entry.retries === 0) {
                entry.retries = 1;
                entry.state = 'retrying';
                renderCachedPhoto(entry);
                setTimeout(() => {
                    entry.state = 'loading';
                    image.src = PHOTO_URL + encodeURIComponent(login) + `&_badge_retry=${Date.now()}`;
                }, 1000);
                return;
            }

            entry.state = 'error';
            renderCachedPhoto(entry);
        });

        image.src = PHOTO_URL + encodeURIComponent(login);
        return entry;
    }

    function preloadHistoryPhotos() {
        preloadScheduled = false;
        for (const table of document.querySelectorAll(HISTORY_SELECTOR)) {
            const headerId = HISTORY_HEADERS.get(table.id);
            const header = table.tHead?.querySelector(`[id="${headerId}"]`);
            if (!header) continue;

            for (const row of table.tBodies[0]?.rows || []) {
                const cell = row.cells[header.cellIndex];
                for (const link of cell?.querySelectorAll('a[href]') || []) {
                    const employee = getHistoryLogin(link);
                    if (employee) getCachedPhoto(employee.login);
                }
            }
        }
    }

    function scheduleHistoryPreload(node) {
        const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
        const inHistory = element?.closest(HISTORY_SELECTOR);
        const hasHistory = node?.querySelector?.(HISTORY_SELECTOR);
        if ((!inHistory && !hasHistory) || preloadScheduled) return;

        preloadScheduled = true;
        queueMicrotask(preloadHistoryPhotos);
    }

    function createPreview() {
        if (previewHost) return;

        previewHost = document.createElement('div');
        previewHost.id = 'badge-photos-preview';
        previewHost.setAttribute('aria-hidden', 'true');
        previewHost.style.cssText = `
            all: initial;
            position: fixed;
            display: none;
            width: ${PREVIEW_SIZE}px;
            height: ${PREVIEW_SIZE}px;
            z-index: 2147483647;
            pointer-events: none;
        `;

        const root = previewHost.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent = `
            .card {
                box-sizing: border-box;
                width: 100%;
                height: 100%;
                overflow: hidden;
                border: 1px solid #4b5563;
                border-radius: 6px;
                background: #1f2329;
                box-shadow: 0 3px 12px rgba(0, 0, 0, 0.3);
                display: flex;
                align-items: center;
                justify-content: center;
            }

            img {
                width: 100%;
                height: 100%;
                object-fit: contain;
                border-radius: 3px;
            }

            .status {
                color: #e5e7eb;
                font: 12px/1.3 Arial, sans-serif;
                text-align: center;
            }

            [hidden] {
                display: none;
            }
        `;

        const card = document.createElement('div');
        card.className = 'card';
        previewStatus = document.createElement('span');
        previewStatus.className = 'status';
        card.append(previewStatus);
        root.append(style, card);
        document.body.append(previewHost);
    }

    function positionPreview(pointer) {
        previewPointer = pointer;
        const anchor = pointer ? null : activeLink.getBoundingClientRect();
        const x = pointer?.clientX ?? anchor.left;
        const y = pointer?.clientY ?? anchor.top;
        const margin = VIEWPORT_MARGIN;
        const productPreview = document.getElementById('triglav-photo-preview');
        const productWidth = productPreview?.offsetWidth || PREVIEW_SIZE;
        const productHeight = productPreview?.offsetHeight || PREVIEW_SIZE;
        const productLeft = Math.max(margin, Math.min(x + CURSOR_GAP, window.innerWidth - PREVIEW_SIZE - margin));
        const rightLimit = Math.min(x, productLeft - margin);
        const left = Math.max(margin, Math.min(x - CURSOR_GAP, rightLimit) - productWidth);
        const width = Math.min(productWidth, Math.max(0, rightLimit - left));
        const top = Math.max(margin, Math.min(y + CURSOR_GAP, window.innerHeight - PREVIEW_SIZE - margin));
        previewHost.style.left = `${left}px`;
        previewHost.style.top = `${top}px`;
        previewHost.style.width = `${width}px`;
        previewHost.style.height = `${productHeight}px`;
        previewHost.style.visibility = width > 1 ? 'visible' : 'hidden';
    }

    function showPreview(pointer) {
        const employee = getHistoryLogin(activeLink);
        if (!activeLink?.isConnected || employee?.login !== activeLogin || !document.body) {
            hidePreview();
            return;
        }

        createPreview();
        previewImage?.remove();
        const entry = getCachedPhoto(activeLogin);
        previewImage = entry.image;
        previewStatus.parentElement.append(entry.image);
        renderCachedPhoto(entry);
        positionPreview(pointer);
        previewHost.style.display = 'block';
    }

    function startPreview(event) {
        const employee = getHistoryLogin(event.target);
        if (!employee) return;
        const pointer = event.type === 'mouseover' ? event : null;
        if (activeLink === employee.link && activeLogin === employee.login) {
            if (pointer) positionPreview(pointer);
            return;
        }

        hidePreview();
        activeLink = employee.link;
        activeLogin = employee.login;
        showPreview(pointer);
        if (pointer) {
            requestAnimationFrame(() => {
                if (activeLink === employee.link && previewPointer) positionPreview(previewPointer);
            });
        }
    }

    function leavePreview(event) {
        if (!activeLink || !activeLink.contains(event.target)) return;
        if (event.relatedTarget && activeLink.contains(event.relatedTarget)) return;
        hidePreview();
    }

    document.addEventListener('mouseover', startPreview);
    document.addEventListener('mousemove', event => {
        if (activeLink?.contains(event.target)) positionPreview(event);
    });
    document.addEventListener('mouseout', leavePreview);
    document.addEventListener('focusin', startPreview);
    document.addEventListener('focusout', leavePreview);
    document.addEventListener('scroll', hidePreview, true);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') hidePreview();
    });
    window.addEventListener('resize', hidePreview);
    window.addEventListener('blur', hidePreview);

    function findSection(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
        if (node.matches(EMPLOYEE_SECTION_SELECTOR)) return node;
        return node.closest(EMPLOYEE_SECTION_SELECTOR);
    }

    function setAttribute(element, name, value) {
        if (element.getAttribute(name) !== value) {
            element.setAttribute(name, value);
        }
    }

    function updateEmployeePhoto(section) {
        const table = section.querySelector(EMPLOYEE_TABLE_SELECTOR);
        const login = (table?.getAttribute('data-row-id') || '').trim();
        if (!login) return;

        const image = section.querySelector(EMPLOYEE_PHOTO_SELECTOR);
        if (!image) return;

        const target = PHOTO_URL + encodeURIComponent(login);

        image.loading = 'eager';
        image.decoding = 'async';

        if (!image.getAttribute('alt')) {
            image.setAttribute('alt', `Employee photo: ${login}`);
        }

        if (image.hasAttribute('data-src')) {
            setAttribute(image, 'data-src', target);
        }

        if (image.hasAttribute('srcset')) {
            setAttribute(image, 'srcset', target);
        }

        setAttribute(image, 'src', target);
    }

    function flushSections() {
        flushScheduled = false;

        for (const section of pendingSections) {
            updateEmployeePhoto(section);
        }

        pendingSections.clear();
    }

    function scheduleSection(section) {
        if (!section) return;

        pendingSections.add(section);

        if (!flushScheduled) {
            flushScheduled = true;
            queueMicrotask(flushSections);
        }
    }

    function scanNode(node) {
        scheduleSection(findSection(node));
        scheduleHistoryPreload(node);

        if (node?.querySelectorAll) {
            node.querySelectorAll(EMPLOYEE_SECTION_SELECTOR).forEach(scheduleSection);
        }
    }

    const observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
            scheduleHistoryPreload(mutation.target);
            if (mutation.type === 'attributes') {
                scheduleSection(findSection(mutation.target));
                continue;
            }

            scheduleSection(findSection(mutation.target));
            mutation.addedNodes.forEach(scanNode);
        }

        if (activeLink && (!activeLink.isConnected || getHistoryLogin(activeLink)?.login !== activeLogin)) {
            hidePreview();
        }
    });

    observer.observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['src', 'srcset', 'data-src', 'data-row-id', 'href']
    });

    scanNode(document);
})();
