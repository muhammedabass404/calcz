/* ==========================================================================
   CalcWorld Executive Print Report Engine v2.0
   Dynamically builds a clean, branded, print-ready report (#cw-print-sheet)
   from the live calculator state on `beforeprint` and `window.printReport()`.
   Zero external dependencies. Does NOT alter the on-screen UI or formulas.
   ========================================================================== */
(function () {
    'use strict';

    var UPDATERS = [
        'updatePrintTab',
        'updatePrintReport',
        'renderPrintReport',
        'generatePrintReport',
        'updatePrintView',
        'updatePrintDate',
        'updatePrintReportFields'
    ];

    function runNativeUpdaters() {
        for (var i = 0; i < UPDATERS.length; i++) {
            var fnName = UPDATERS[i];
            if (typeof window[fnName] === 'function') {
                try { window[fnName](); } catch (e) {}
            }
        }
        var dateElems = document.querySelectorAll(
            '#printDate, #print-date, #printReportDate, #printTimestamp, #print-timestamp, #printGeneratedDate, #report-date-stamp'
        );
        var nowStr = new Date().toLocaleDateString('en-US', {
            year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit'
        });
        for (var j = 0; j < dateElems.length; j++) {
            if (dateElems[j] && !dateElems[j].textContent.trim()) {
                dateElems[j].textContent = nowStr;
            }
        }
    }

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function getCleanText(el) {
        return (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').trim();
    }

    function isHiddenEl(el) {
        if (!el || el.nodeType !== 1) return true;
        if (el.closest('[aria-hidden="true"], .hidden, [style*="display:none"], [style*="display: none"], header, nav, footer, article, #related-calculators, .no-print, .print\\:hidden, #toast, #loadingOverlay')) {
            return true;
        }
        var cs;
        try { cs = window.getComputedStyle(el); } catch (e) { return false; }
        return cs && (cs.display === 'none' || cs.visibility === 'hidden');
    }

    function getReportMeta() {
        var h1 = document.querySelector('main h1, h1');
        var title = getCleanText(h1) || document.title.split('|')[0].trim() || 'CalcWorld Calculation Report';

        var metaDesc = document.querySelector('meta[name="description"]');
        var subtitle = metaDesc ? (metaDesc.getAttribute('content') || '').trim() : '';
        if (subtitle.length > 140) subtitle = subtitle.slice(0, 137).replace(/\s+\S*$/, '') + '...';

        // Try extracting category from breadcrumb link or JSON-LD
        var category = 'Calculation Report';
        var crumb = document.querySelector('nav a[href*="cat="], [aria-label="Breadcrumb"] a:nth-of-type(2)');
        if (crumb && getCleanText(crumb)) {
            category = getCleanText(crumb).replace(/\s*Calculators?\s*$/i, '').trim() || category;
        }

        var canonicalEl = document.querySelector('link[rel="canonical"]');
        var url = canonicalEl ? canonicalEl.getAttribute('href') : window.location.href.split('?')[0].split('#')[0];

        var now = new Date();
        var dateStr = now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        var timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
        var slugPart = (url.split('/').pop() || 'CW').replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || 'CW';
        var refId = 'CW-' + slugPart + '-' + now.getFullYear() +
            String(now.getMonth() + 1).padStart(2, '0') +
            String(now.getDate()).padStart(2, '0');

        return {
            title: title,
            subtitle: subtitle,
            category: category,
            url: url,
            dateStr: dateStr,
            timeStr: timeStr,
            refId: refId
        };
    }

    function getLabelForControl(ctrl) {
        if (ctrl.id) {
            try {
                var lbl = document.querySelector('label[for="' + CSS.escape(ctrl.id) + '"]');
                if (lbl) return getCleanText(lbl);
            } catch (e) {}
        }
        var wrapLabel = ctrl.closest('label');
        if (wrapLabel) {
            var clone = wrapLabel.cloneNode(true);
            var inputs = clone.querySelectorAll('input, select, textarea, button, svg');
            for (var i = 0; i < inputs.length; i++) inputs[i].remove();
            var t = getCleanText(clone);
            if (t) return t;
        }
        var parent = ctrl.parentElement;
        for (var depth = 0; depth < 3 && parent; depth++) {
            var prev = parent.querySelector('label, .input-label');
            if (prev && prev !== ctrl && getCleanText(prev).length > 0 && getCleanText(prev).length < 70) {
                return getCleanText(prev);
            }
            parent = parent.parentElement;
        }
        return ctrl.getAttribute('aria-label') || ctrl.getAttribute('placeholder') || ctrl.name || ctrl.id || '';
    }

    function harvestInputs() {
        var root = document.querySelector('main') || document.body;
        var controls = root.querySelectorAll('input, select, textarea');
        var rows = [];
        var seen = {};

        for (var i = 0; i < controls.length; i++) {
            var el = controls[i];
            var tag = el.tagName.toLowerCase();
            var type = (el.getAttribute('type') || '').toLowerCase();

            if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'file' || type === 'password' || type === 'search') {
                continue;
            }
            if (el.closest('form[action*="subscribe"], .lead-box, [id*="lead"], #cw-print-sheet')) continue;
            if (isHiddenEl(el)) continue;

            var label = getLabelForControl(el);
            if (!label || label.length > 80) continue;
            label = label.replace(/:\s*$/, '').trim();

            var value = '';
            if (type === 'checkbox') {
                value = el.checked ? 'Yes' : 'No';
            } else if (type === 'radio') {
                if (!el.checked) continue;
                value = getCleanText(el.closest('label')) || el.value;
            } else if (tag === 'select') {
                var opt = el.options && el.options[el.selectedIndex];
                value = opt ? getCleanText(opt) : el.value;
            } else {
                value = (el.value || '').trim();
            }

            if (value === '') continue;
            if (type === 'range') {
                var keyR = label.toLowerCase();
                if (seen[keyR]) continue; // Skip duplicate slider when numeric input exists
            }

            var key = label.toLowerCase();
            if (seen[key]) continue;
            seen[key] = true;

            if (value.length > 80) value = value.slice(0, 77) + '...';
            rows.push({ label: label, value: value });
            if (rows.length >= 24) break;
        }

        return rows;
    }

    function snapshotCharts() {
        var root = document.querySelector('main') || document.body;
        var canvases = root.querySelectorAll('canvas');
        var shots = [];

        for (var i = 0; i < canvases.length; i++) {
            var c = canvases[i];
            if (!c.width || !c.height) continue;
            if (c.closest('article, .prose, #related-calculators, #cw-print-sheet')) continue;
            try {
                var dataUrl = c.toDataURL('image/png');
                if (!dataUrl || dataUrl.length < 200) continue;
                var card = c.closest('div.rounded-xl, div.rounded-2xl, div.border, section') || c.parentElement;
                var heading = card ? card.querySelector('h2, h3, h4, .chart-title') : null;
                var title = heading ? getCleanText(heading) : ('Chart ' + (shots.length + 1));
                if (title.length > 70) title = title.slice(0, 67) + '...';
                shots.push({ title: title, src: dataUrl });
            } catch (e) {}
            if (shots.length >= 4) break;
        }
        return shots;
    }

    function findPrimaryResultsNode() {
        // 1. Prefer a dedicated populated #tab-print container
        var printTab = document.getElementById('tab-print');
        if (printTab && getCleanText(printTab).length > 30) {
            return printTab;
        }

        // 2. Next prefer well-known results wrappers
        var selectors = [
            '#resultsSection',
            '#resultsArea',
            '#resultsContainer',
            '#resultsWrapper',
            '#resultsCard',
            '#results-section',
            '#results-container',
            '#results-card',
            '#output-container',
            '#tab-summary',
            '#pane-summary',
            '#summaryTab'
        ];
        for (var i = 0; i < selectors.length; i++) {
            var node = document.querySelector(selectors[i]);
            if (node && getCleanText(node).length > 20) {
                return node;
            }
        }

        // 3. Fallback to main right column results area (never clone full <main> if an input form exists)
        var cols = document.querySelectorAll('main .lg\\:col-span-2, main .lg\\:col-span-7, main .lg\\:col-span-8');
        for (var j = 0; j < cols.length; j++) {
            if (!cols[j].querySelector('form') && getCleanText(cols[j]).length > 20) {
                return cols[j];
            }
        }
        return document.querySelector('main');
    }

    function sanitizeClone(node) {
        var clone = node.cloneNode(true);
        // Strip interactive/redundant elements and replace canvases with PNG snapshots
        var liveCanvases = node.querySelectorAll('canvas');
        var cloneCanvases = clone.querySelectorAll('canvas');
        for (var c = 0; c < cloneCanvases.length; c++) {
            var lc = liveCanvases[c];
            var cc = cloneCanvases[c];
            if (lc && lc.width && lc.height) {
                try {
                    var img = document.createElement('img');
                    img.src = lc.toDataURL('image/png');
                    img.style.maxWidth = '100%';
                    img.style.maxHeight = '220px';
                    img.style.margin = '0 auto';
                    img.style.display = 'block';
                    cc.parentNode.replaceChild(img, cc);
                    continue;
                } catch (e) {}
            }
            if (cc.parentNode) cc.parentNode.removeChild(cc);
        }

        var drop = clone.querySelectorAll(
            'button, form, script, style, iframe, input, select, textarea, .no-print, .print\\:hidden, #loadingOverlay, #emptyState, #toast, .shimmer, #related-calculators, article, .prose'
        );
        for (var i = 0; i < drop.length; i++) {
            if (drop[i].parentNode) drop[i].parentNode.removeChild(drop[i]);
        }

        // Ensure cloned tab panel itself isn't left hidden
        clone.classList.remove('hidden');
        clone.classList.add('active');
        clone.removeAttribute('style');
        return clone;
    }

    function buildInputsTableHtml(rows) {
        if (!rows || rows.length === 0) return '';
        var html = '<table class="cw-pr-inputs-grid"><tbody>';
        for (var i = 0; i < rows.length; i += 2) {
            var a = rows[i];
            var b = rows[i + 1];
            html += '<tr>';
            html += '<td class="cw-k">' + escapeHtml(a.label) + '</td>';
            html += '<td class="cw-v">' + escapeHtml(a.value) + '</td>';
            if (b) {
                html += '<td class="cw-k">' + escapeHtml(b.label) + '</td>';
                html += '<td class="cw-v">' + escapeHtml(b.value) + '</td>';
            } else {
                html += '<td class="cw-k"></td><td class="cw-v"></td>';
            }
            html += '</tr>';
        }
        html += '</tbody></table>';
        return html;
    }

    function buildPrintSheet() {
        runNativeUpdaters();

        var existing = document.getElementById('cw-print-sheet');
        if (existing) existing.remove();

        var meta = getReportMeta();
        var inputs = harvestInputs();
        var resultsNode = findPrimaryResultsNode();
        var hasInlineCharts = resultsNode ? resultsNode.querySelectorAll('canvas').length > 0 : false;
        var extraCharts = hasInlineCharts ? [] : snapshotCharts();

        var sheet = document.createElement('div');
        sheet.id = 'cw-print-sheet';
        sheet.setAttribute('aria-hidden', 'true');

        var headerHtml =
            '<div class="cw-pr-header">' +
                '<div>' +
                    '<div class="cw-pr-brand-row">' +
                        '<span class="cw-pr-logo">CW</span>' +
                        '<span class="cw-pr-brand-name">Calc<span>World</span></span>' +
                        '<span class="cw-pr-cat-badge">' + escapeHtml(meta.category) + '</span>' +
                    '</div>' +
                    '<div class="cw-pr-title">' + escapeHtml(meta.title) + '</div>' +
                    (meta.subtitle ? '<p class="cw-pr-subtitle">' + escapeHtml(meta.subtitle) + '</p>' : '') +
                '</div>' +
                '<div class="cw-pr-meta">' +
                    '<div>Ref: <span class="cw-pr-ref">' + escapeHtml(meta.refId) + '</span></div>' +
                    '<div><strong>Date:</strong> ' + escapeHtml(meta.dateStr) + '</div>' +
                    '<div><strong>Time:</strong> ' + escapeHtml(meta.timeStr) + '</div>' +
                '</div>' +
            '</div>';

        var inputsHtml = '';
        if (inputs.length > 0) {
            inputsHtml =
                '<div class="cw-pr-section">' +
                    '<div class="cw-pr-section-title">Input Parameters</div>' +
                    buildInputsTableHtml(inputs) +
                '</div>';
        }

        var resultsHtml =
            '<div class="cw-pr-section">' +
                '<div class="cw-pr-section-title">Calculation Report &amp; Results</div>' +
                '<div class="cw-pr-results-body" id="cw-pr-results-slot"></div>' +
            '</div>';

        var chartsHtml = '';
        if (extraCharts.length > 0) {
            var cls = extraCharts.length === 1 ? 'cw-pr-charts-grid cw-single' : 'cw-pr-charts-grid';
            chartsHtml =
                '<div class="cw-pr-section">' +
                    '<div class="cw-pr-section-title">Visual Analysis</div>' +
                    '<div class="' + cls + '">';
            for (var k = 0; k < extraCharts.length; k++) {
                chartsHtml +=
                    '<div class="cw-pr-chart-card">' +
                        '<div class="cw-pr-chart-label">' + escapeHtml(extraCharts[k].title) + '</div>' +
                        '<img class="cw-pr-chart-img" src="' + extraCharts[k].src + '" alt="' + escapeHtml(extraCharts[k].title) + '">' +
                    '</div>';
            }
            chartsHtml += '</div></div>';
        }

        var footerHtml =
            '<div class="cw-pr-footer">' +
                '<div class="cw-pr-footer-disclaimer">' +
                    '<strong>Disclaimer:</strong> This report was generated client-side by CalcWorld for educational, informational, and planning purposes only. It does not constitute certified financial, medical, engineering, tax, or legal advice. Verify critical decisions with a licensed professional.' +
                '</div>' +
                '<div class="cw-pr-footer-right">' +
                    '<div><strong>CalcWorld Engine 2026</strong></div>' +
                    '<div>' + escapeHtml(meta.url) + '</div>' +
                '</div>' +
            '</div>';

        sheet.innerHTML = headerHtml + inputsHtml + resultsHtml + chartsHtml + footerHtml;

        if (resultsNode) {
            var slot = sheet.querySelector('#cw-pr-results-slot');
            if (slot) slot.appendChild(sanitizeClone(resultsNode));
        }

        document.body.appendChild(sheet);
        document.body.classList.add('cw-print-ready');
    }

    function cleanupPrintSheet() {
        document.body.classList.remove('cw-print-ready');
        var sheet = document.getElementById('cw-print-sheet');
        if (sheet) sheet.remove();
    }

    window.printReport = function () {
        try {
            buildPrintSheet();
        } catch (e) {
            console.warn('CalcWorld print builder warning:', e);
        }
        setTimeout(function () {
            window.print();
        }, 80);
    };

    window.addEventListener('beforeprint', function () {
        try {
            buildPrintSheet();
        } catch (e) {}
    });

    window.addEventListener('afterprint', function () {
        cleanupPrintSheet();
    });
})();
