// Configure API_BASE if hosting simple-pwa separately from the Node server.
const API_BASE = '';
const STORAGE_KEY = 'council_simple_pwa_v1';

const MODELS = [
  { id: 'hydrogen-balanced', name: 'Gemini 4 Hydrogen', costPer1k: 0.0004 },
  { id: 'flash-lite', name: 'Gemini 3.1 Flash Lite', costPer1k: 0.0001 },
  { id: 'hydrogen-critic', name: 'Gemini 4 Critic', costPer1k: 0.0004 },
  { id: 'chatgpt-gpt4o', name: 'ChatGPT (GPT-4o)', costPer1k: 0.0004 },
  { id: 'copilot-work', name: 'Copilot (GPT-4.1)', costPer1k: 0.0010 },
];

let state = loadState();
let deferredPrompt = null;

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {
    activeAccountId: null,
    accounts: [],
    activeThreadId: null,
    turns: [],
    config: {
      leaderModelId: 'hydrogen-balanced',
      activeModelIds: ['hydrogen-balanced', 'flash-lite', 'hydrogen-critic'],
      keepContextByModel: {
        'hydrogen-balanced': true,
        'flash-lite': false,
        'hydrogen-critic': false,
        'chatgpt-gpt4o': true,
        'copilot-work': true,
      },
    },
  };
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById('install-btn')?.classList.remove('hidden');
});

document.getElementById('install-btn')?.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  await deferredPrompt.prompt();
  deferredPrompt = null;
  document.getElementById('install-btn')?.classList.add('hidden');
});

const modelsPanel = document.getElementById('models-panel');
const accountPanel = document.getElementById('account-panel');

document.getElementById('toggle-models-btn')?.addEventListener('click', () => {
  modelsPanel?.classList.toggle('hidden');
  accountPanel?.classList.add('hidden');
});

document.getElementById('switch-account-btn')?.addEventListener('click', () => {
  accountPanel?.classList.toggle('hidden');
  modelsPanel?.classList.add('hidden');
});

document.getElementById('close-account-btn')?.addEventListener('click', () => {
  accountPanel?.classList.add('hidden');
});

document.getElementById('login-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const label = document.getElementById('login-label').value.trim();
  const res = await fetch(`${API_BASE}/api/accounts/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, label }),
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || 'Login failed');
  state.accounts = data.accounts;
  state.activeAccountId = data.account.id;
  state.activeThreadId = data.threads[0]?.id || null;
  state.turns = data.threads[0]?.turns || [];
  saveState();
  accountPanel?.classList.add('hidden');
  render();
});

document.getElementById('chat-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('prompt-input');
  const prompt = input.value.trim();
  if (!prompt || !state.activeAccountId) {
    if (!state.activeAccountId) accountPanel?.classList.remove('hidden');
    return;
  }
  input.value = '';
  await runOrchestration(prompt);
});

async function runOrchestration(prompt) {
  const feed = document.getElementById('chat-feed');
  const liveCard = document.createElement('div');
  liveCard.className = 'msg-leader';
  liveCard.innerHTML = `<div class="msg-meta">Gathering live previews...</div><div class="preview-list"></div>`;
  feed.appendChild(liveCard);
  feed.scrollTop = feed.scrollHeight;

  const res = await fetch(`${API_BASE}/api/chat/orchestrate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accountId: state.activeAccountId,
      threadId: state.activeThreadId,
      prompt,
      config: state.config,
    }),
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split('\n\n');
    buf = frames.pop() || '';
    for (const frame of frames) {
      let ev = 'message';
      let dataStr = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event: ')) ev = line.slice(7).trim();
        if (line.startsWith('data: ')) dataStr += line.slice(6);
      }
      if (!dataStr) continue;
      const payload = JSON.parse(dataStr);
      if (ev === 'member') {
        const row = document.createElement('div');
        row.textContent = `${payload.modelName}: ${payload.preview || payload.error || 'Done'}`;
        liveCard.querySelector('.preview-list')?.appendChild(row);
      } else if (ev === 'phase' && payload.phase === 'synthesizing') {
        liveCard.querySelector('.msg-meta').textContent = `${payload.leaderModelName} is merging answers...`;
      } else if (ev === 'complete') {
        state.turns = payload.thread.turns;
        state.activeThreadId = payload.thread.id;
        state.accounts = state.accounts.map((a) => (a.id === payload.account.id ? payload.account : a));
        saveState();
        render();
      }
    }
  }
}

function render() {
  const acc = state.accounts.find((a) => a.id === state.activeAccountId);
  document.getElementById('account-credits').textContent = acc
    ? `${acc.label}: ${Math.round(acc.creditsUsed)} cr`
    : 'Not signed in';

  const modelsList = document.getElementById('models-list');
  modelsList.innerHTML = '';
  for (const m of MODELS) {
    const isActive = state.config.activeModelIds.includes(m.id);
    const isLeader = state.config.leaderModelId === m.id;
    const keepCtx = state.config.keepContextByModel[m.id] ?? true;

    const row = document.createElement('div');
    row.className = 'model-row';
    row.innerHTML = `
      <div><strong>${m.name}</strong> <span class="mono">~$${m.costPer1k.toFixed(4)}/1k tok</span></div>
      <div class="row-controls">
        <button class="btn-secondary" data-act="ctx">${keepCtx ? 'Context On' : 'Stateless'}</button>
        <button class="${isLeader ? 'btn-primary' : 'btn-secondary'}" data-act="lead">${isLeader ? 'Leader' : 'Set Lead'}</button>
        <button class="${isActive ? 'btn-primary' : 'btn-secondary'}" data-act="toggle">${isActive ? 'Enabled' : 'Disabled'}</button>
      </div>
    `;
    row.querySelector('[data-act="ctx"]').onclick = () => {
      state.config.keepContextByModel[m.id] = !keepCtx;
      saveState();
      render();
    };
    row.querySelector('[data-act="lead"]').onclick = () => {
      state.config.leaderModelId = m.id;
      saveState();
      render();
    };
    row.querySelector('[data-act="toggle"]').onclick = () => {
      if (isActive && state.config.activeModelIds.length === 1) return;
      state.config.activeModelIds = isActive
        ? state.config.activeModelIds.filter((id) => id !== m.id)
        : [...state.config.activeModelIds, m.id];
      saveState();
      render();
    };
    modelsList.appendChild(row);
  }

  const accountsList = document.getElementById('accounts-list');
  accountsList.innerHTML = '';
  for (const a of state.accounts) {
    const row = document.createElement('div');
    row.className = 'account-row';
    row.innerHTML = `<div><strong>${a.label}</strong> (${a.email})</div>`;
    const btn = document.createElement('button');
    btn.className = a.id === state.activeAccountId ? 'btn-primary' : 'btn-secondary';
    btn.textContent = a.id === state.activeAccountId ? 'Active' : 'Use';
    btn.onclick = () => {
      state.activeAccountId = a.id;
      saveState();
      render();
    };
    row.appendChild(btn);
    accountsList.appendChild(row);
  }

  const feed = document.getElementById('chat-feed');
  feed.innerHTML = '';
  for (const t of state.turns) {
    const u = document.createElement('div');
    u.className = 'msg-user';
    u.textContent = t.prompt;
    feed.appendChild(u);

    const card = document.createElement('div');
    card.className = 'msg-leader';
    card.innerHTML = `
      <div class="msg-meta">${t.synthesis.leaderModelName} · ${t.totalUsage.totalTokens} tok · $${t.totalUsage.costUsd.toFixed(4)}</div>
      <div class="msg-body"></div>
      <div class="preview-list"></div>
    `;
    card.querySelector('.msg-body').textContent = t.synthesis.text;
    const plist = card.querySelector('.preview-list');
    for (const m of t.memberResponses) {
      const p = document.createElement('div');
      p.textContent = `${m.modelName}: ${m.preview || m.error || ''}`;
      plist.appendChild(p);
    }
    feed.appendChild(card);
  }

  document.getElementById('composer-meta').textContent = `Lead: ${state.config.leaderModelId} · ${state.config.activeModelIds.length} active AIs`;
}

render();
