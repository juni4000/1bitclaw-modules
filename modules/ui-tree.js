// BitClaw ui-tree.js v1.0
// Generic tree renderer + agent-centric structure tree for Liquid Loader
// Exports: window.UITree = { render(), test() } + agent structure binding

// Generic UITree module (works standalone or in liquid.html)
window.UITree = {
    render(containerId, nodes, opts = {}) {
        const container = document.getElementById(containerId);
        if (!container) {
            if (window.log) log('ERR', `Container #${containerId} not found`);
            return;
        }
        container.innerHTML = '';
        this._injectStyles();
        const tree = this._buildTree(nodes, opts);
        container.appendChild(tree);
        if (window.log) log('OK', `UITree rendered ${nodes.length} root nodes in #${containerId}`);
    },

    _injectStyles() {
        if (document.getElementById('ui-tree-styles')) return;
        const style = document.createElement('style');
        style.id = 'ui-tree-styles';
        style.textContent = `
            .ui-tree { font-family: 'JetBrains Mono', monospace; font-size: 12px; line-height: 1.6; color: var(--text, #e2e8f0); }
            .ui-tree-node { padding: 4px 0; }
            .ui-tree-node .ui-tree-node { margin-left: 20px; }
            .ui-tree-toggle { cursor: pointer; user-select: none; display: inline-block; width: 16px; text-align: center; color: var(--text2, #94a3b8); transition: color 0.2s; }
            .ui-tree-toggle:hover { color: var(--accent, #7c3aed); }
            .ui-tree-toggle.collapsed::before { content: '▶'; }
            .ui-tree-toggle.expanded::before { content: '▼'; }
            .ui-tree-label { display: inline; cursor: pointer; padding: 2px 4px; border-radius: 3px; transition: background 0.2s; }
            .ui-tree-label:hover { background: var(--bg3, #141c2e); }
            .ui-tree-children { display: none; }
            .ui-tree-children.visible { display: block; }
        `;
        document.head.appendChild(style);
    },

    _buildTree(nodes, opts) {
        const div = document.createElement('div');
        div.className = 'ui-tree';
        nodes.forEach(node => {
            const item = this._buildNode(node, opts);
            div.appendChild(item);
        });
        return div;
    },

    _buildNode(node, opts) {
        const div = document.createElement('div');
        div.className = 'ui-tree-node';
        const hasChildren = node.children && node.children.length > 0;
        if (hasChildren) {
            const toggle = document.createElement('span');
            toggle.className = 'ui-tree-toggle expanded';
            toggle.onclick = (e) => {
                e.stopPropagation();
                toggle.classList.toggle('collapsed');
                toggle.classList.toggle('expanded');
                childrenDiv.classList.toggle('visible');
            };
            div.appendChild(toggle);
        } else {
            const spacer = document.createElement('span');
            spacer.className = 'ui-tree-toggle';
            spacer.style.pointerEvents = 'none';
            div.appendChild(spacer);
        }
        const label = document.createElement('span');
        label.className = 'ui-tree-label';
        label.textContent = (node.icon || '📄') + ' ' + (node.label || 'Node');
        if (node.onclick) label.onclick = node.onclick;
        div.appendChild(label);
        if (hasChildren) {
            const childrenDiv = document.createElement('div');
            childrenDiv.className = 'ui-tree-children visible';
            const childTree = this._buildTree(node.children, opts);
            childrenDiv.appendChild(childTree);
            div.appendChild(childrenDiv);
        }
        return div;
    },

    test() {
        const panel = document.createElement('div');
        panel.id = 'ui-tree-test-panel';
        panel.style.cssText = `position:fixed;bottom:20px;right:20px;background:var(--bg2,#0e1420);border:2px solid var(--green,#22c55e);border-radius:8px;padding:16px;width:320px;max-height:500px;overflow:auto;z-index:10000;box-shadow:0 8px 32px rgba(0,0,0,0.5);font-family:monospace;`;
        document.body.appendChild(panel);
        const sampleTree = [
            { label: 'Agents', icon: '🤖', children: [
                { label: 'Agent-1', icon: '🧠' },
                { label: 'Agent-2', icon: '🧠' },
                { label: 'Agent-3', icon: '🧠', children: [
                    { label: 'Child Node A', icon: '📦' },
                    { label: 'Child Node B', icon: '📦' }
                ]}
            ]},
            { label: 'Profiles', icon: '👤', children: [
                { label: 'Profile A', icon: '📋' },
                { label: 'Profile B', icon: '📋' }
            ]},
            { label: 'Nodes', icon: '🔗', children: [
                { label: 'Node-1', icon: '🔐' },
                { label: 'Node-2', icon: '🔐' }
            ]},
            { label: 'Transactions', icon: '⛓️', children: [
                { label: 'TX 1a2b3c...', icon: '📝' }
            ]}
        ];
        this.render('ui-tree-test-panel', sampleTree);
        if (window.log) log('OK', 'UITree test panel injected at bottom-right');
    }
};

if (window.log) log('OK', 'UITree module loaded: call UITree.test() or UITree.render(id, nodes)');

// Liquid.html agent structure binding (IIFE)
(function () {
    if (typeof window === 'undefined') return;
    const bc = window.bitclaw;
    if (!bc || !bc.state) return;

    const state = bc.state;

    const panel = document.getElementById('agent-structure-panel');
    const treeRoot = document.getElementById('agent-structure-tree');
    const detailsRoot = document.getElementById('agent-structure-details');
    if (!panel || !treeRoot || !detailsRoot) return;

    const STORAGE_KEY = 'liquidAgentTreeExpanded';
    const expandedNodes = new Set();
    let activeNodeId = null;

    // --- Non-blocking dialog helper (popup-hang fix) ------------------------
    // Native alert()/confirm()/prompt() block the whole tab with an OS-level
    // dialog until a human dismisses it, and are invisible to the DOM-driven
    // browser-automation tooling this app is tested with (see contracts.js's
    // notify/confirmAsync/promptAsync and shell.js's _shellConfirmAsync for
    // the established pattern elsewhere in this codebase). ui-tree.js only
    // ever called alert(), so only its drop-in replacement is needed here.
    // Anchored under #v3 (falling back to document.body) so the app's
    // --text/--bg2/--accent custom properties, scoped to #v3, resolve
    // correctly — same custom properties this file's own _injectStyles()
    // block above already relies on.
    function _toast(msg, ms = 4000) {
        const root = document.getElementById('v3') || document.body;
        let el = document.getElementById('ui-tree-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'ui-tree-toast';
            el.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:99999;max-width:420px;padding:10px 16px;border-radius:8px;font-family:"JetBrains Mono",monospace;font-size:12px;line-height:1.5;background:var(--bg2,#0e1420);color:var(--text,#e2e8f0);border:1px solid var(--accent,#7c3aed);box-shadow:0 8px 32px rgba(0,0,0,0.5);opacity:0;transition:opacity .2s;pointer-events:none';
            root.appendChild(el);
        }
        el.textContent = String(msg ?? '');
        el.style.opacity = '1';
        clearTimeout(_toast._timer);
        _toast._timer = setTimeout(() => { el.style.opacity = '0'; }, ms);
    }

    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            for (const id of JSON.parse(raw)) expandedNodes.add(id);
        }
    } catch (_) { }

    function persistExpanded() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify([...expandedNodes]));
        } catch (_) { }
    }

    function getOverview() {
        const agId = state.currentAgentId || 'primary';
        const ag = state.agentKeys[agId] || {};
        const modulesCount = Object.keys(state.modules || {}).length;
        const postedCount = Object.keys(state.postedModules || {}).length;
        const txqCount = (state.txQueue || []).length;

        return {
            id: 'overview',
            icon: '🧭',
            label: 'Overview',
            meta: {
                agentId: agId,
                agentName: ag.name || 'Primary Agent',
                address: ag.address || '(no address yet)',
                modulesCount,
                postedCount,
                txQueueCount: txqCount
            },
            children: []
        };
    }

    function getAgentNodes() {
        const entries = Object.entries(state.agentKeys || {});
        return {
            id: 'agents',
            icon: '🤖',
            label: 'Agent Keys',
            count: entries.length,
            children: entries.map(([id, k]) => ({
                id: `agent-${id}`,
                icon: '🔑',
                label: k.name ? `${k.name} (${id})` : id,
                meta: {
                    id,
                    name: k.name || '',
                    address: k.address,
                    wifPreview: k.wif ? k.wif.slice(0, 6) + '…' : '(hidden)'
                },
                children: []
            }))
        };
    }

    function getLoadedModuleNodes() {
        const entries = Object.entries(state.modules || {});
        return {
            id: 'modules',
            icon: '📦',
            label: 'Loaded Modules',
            count: entries.length,
            children: entries.map(([id, m]) => ({
                id: `module-${id}`,
                icon: '📦',
                label: id,
                meta: {
                    txid: m.txid || '(from manifest)',
                    status: m.status || 'done',
                    codeSize: m.code ? m.code.length : 0
                },
                children: []
            }))
        };
    }

    function getPostedModuleNodes() {
        const entries = Object.entries(state.postedModules || {});
        return {
            id: 'posted',
            icon: '🔗',
            label: 'Posted Modules',
            count: entries.length,
            children: entries.map(([id, txid]) => ({
                id: `posted-${id}`,
                icon: '🔗',
                label: id,
                meta: { txid },
                children: []
            }))
        };
    }

    function getQueueNodes() {
        const txq = state.txQueue || [];
        return {
            id: 'queues',
            icon: '⏳',
            label: 'Queues',
            children: [
                {
                    id: 'queue-tx',
                    icon: '⏳',
                    label: 'TX Queue',
                    count: txq.length,
                    meta: { size: txq.length },
                    children: []
                }
            ]
        };
    }

    const AGENT_TREE_STRUCTURE = [
        getOverview,
        getAgentNodes,
        getLoadedModuleNodes,
        getPostedModuleNodes,
        getQueueNodes
    ];

    function buildTreeModel() {
        return AGENT_TREE_STRUCTURE.map(fn => fn()).filter(Boolean);
    }

    function clearChildren(el) {
        while (el.firstChild) el.removeChild(el.firstChild);
    }

    function renderDetails(node) {
        clearChildren(detailsRoot);
        const h4 = document.createElement('h4');
        h4.textContent = node.label || 'Details';
        detailsRoot.appendChild(h4);

        const meta = node.meta || {};
        const pre = document.createElement('pre');
        pre.style.margin = '0';
        pre.style.whiteSpace = 'pre-wrap';
        pre.style.wordBreak = 'break-all';
        pre.textContent = JSON.stringify(meta, null, 2);
        detailsRoot.appendChild(pre);

        const actions = document.createElement('div');
        actions.className = 'ast-actions';

        if (node.id === 'queue-tx') {
            const clearBtn = document.createElement('button');
            clearBtn.textContent = 'Clear TX Queue (local)';
            clearBtn.onclick = () => {
                const before = (state.txQueue || []).length;
                state.txQueue = [];
                if (typeof window.log === 'function') {
                    window.log('AGENT', `Agent structure: cleared TX queue (${before} bundle(s))`, 'ok');
                }
                renderAgentTree();
            };
            actions.appendChild(clearBtn);
        }

        if (node.id === 'overview') {
            const refreshBtn = document.createElement('button');
            refreshBtn.textContent = 'Refresh Overview';
            refreshBtn.onclick = () => renderAgentTree();
            actions.appendChild(refreshBtn);
        }

        if (node.id.startsWith('module-')) {
            const moduleId = node.id.replace('module-', '');
            const viewBtn = document.createElement('button');
            viewBtn.textContent = 'View Module Code';
            viewBtn.onclick = () => {
                const mod = state.modules[moduleId];
                if (!mod || !mod.code) {
                    _toast('No code captured for this module.');
                    return;
                }
                const preview = window.open('', '_blank', 'width=800,height=600');
                if (!preview) return;
                preview.document.write('<pre style="white-space:pre-wrap;word-break:break-all;font-family:monospace;font-size:11px;padding:12px;background:#020617;color:#e2e8f0;">' +
                    mod.code.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] || c)) +
                    '</pre>');
                preview.document.close();
            };
            actions.appendChild(viewBtn);
        }

        if (actions.childNodes.length > 0) {
            detailsRoot.appendChild(actions);
        }
    }

    function renderAgentTree() {
        const model = buildTreeModel();
        clearChildren(treeRoot);

        function renderNode(node, level) {
            const hasChildren = node.children && node.children.length > 0;
            const isExpanded = expandedNodes.has(node.id);

            const wrapper = document.createElement('div');
            wrapper.className = 'ast-node';

            const item = document.createElement('div');
            item.className = 'ast-item';
            if (node.id === activeNodeId) item.classList.add('active');
            item.style.paddingLeft = 6 + level * 10 + 'px';

            const toggle = document.createElement('span');
            toggle.className = 'ast-toggle';
            toggle.textContent = hasChildren ? (isExpanded ? '▾' : '▸') : '';

            const label = document.createElement('div');
            label.className = 'ast-label';

            const icon = document.createElement('span');
            icon.className = 'ast-label-icon';
            icon.textContent = node.icon || '•';

            const text = document.createElement('span');
            text.textContent = node.label || node.id;

            label.appendChild(icon);
            label.appendChild(text);

            if (typeof node.count === 'number') {
                const badge = document.createElement('span');
                badge.className = 'ast-count';
                badge.textContent = String(node.count);
                item.appendChild(badge);
            }

            item.insertBefore(label, item.firstChild);
            item.insertBefore(toggle, item.firstChild);

            item.onclick = () => {
                if (hasChildren && event && event.target === toggle) {
                    // handled by toggle click
                    return;
                }
                activeNodeId = node.id;
                renderAgentTree();
                renderDetails(node);
            };

            if (hasChildren) {
                toggle.style.cursor = 'pointer';
                toggle.onclick = (ev) => {
                    ev.stopPropagation();
                    if (expandedNodes.has(node.id)) {
                        expandedNodes.delete(node.id);
                    } else {
                        expandedNodes.add(node.id);
                    }
                    persistExpanded();
                    renderAgentTree();
                };
            }

            wrapper.appendChild(item);

            if (hasChildren && isExpanded) {
                const childrenWrap = document.createElement('div');
                childrenWrap.className = 'ast-children';
                for (const child of node.children) {
                    childrenWrap.appendChild(renderNode(child, level + 1));
                }
                wrapper.appendChild(childrenWrap);
            }

            return wrapper;
        }

        for (const root of model) {
            treeRoot.appendChild(renderNode(root, 0));
        }

        if (!activeNodeId && model.length) {
            activeNodeId = model[0].id;
            renderDetails(model[0]);
        }
    }

    if (bc.util) {
        bc.util.refreshAgentTree = renderAgentTree;
    }

    renderAgentTree();
})();

