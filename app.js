(() => {
  'use strict';

  const BANK = window.QUESTION_BANK;
  if (!BANK || !Array.isArray(BANK.questions)) {
    document.getElementById('main-content').innerHTML =
      '<div class="empty-state">题库数据加载失败，请确认 data.js 存在。</div>';
    return;
  }

  const STORAGE_KEY = 'gailun_qbank_state_v1';
  const TYPE_LABELS = {
    single: '单选题',
    multi: '多选题',
    short: '简答题',
    essay: '论述题',
  };
  const TYPE_ORDER = ['single', 'multi', 'short', 'essay'];

  const qById = new Map();
  const qByType = { single: [], multi: [], short: [], essay: [] };
  BANK.questions.forEach((q) => {
    qById.set(q.id, q);
    if (qByType[q.type]) qByType[q.type].push(q);
  });

  // ===== Persistent State =====
  const defaultState = () => ({
    progress: {},       // { [id]: { status: 'mastered'|'wrong'|'learning', right: 0, wrong: 0 } }
    wrongBook: {},      // { [id]: count }
    favorites: {},      // { [id]: true }
    notes: {},          // { [id]: string }
    settings: {
      theme: 'light',
      font: 'medium',
      autoNext: true,
      autoRemoveWrong: true,
    },
    lastSession: null,  // { title, ids, index, mode }
  });

  let state = loadState();

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        settings: { ...defaultState().settings, ...(parsed.settings || {}) },
      };
    } catch {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn('localStorage save failed', e);
    }
  }

  // ===== Runtime View State =====
  let activeTab = 'home'; // 'home' | 'study' | 'exam' | 'review'

  // Current Study Session
  let study = {
    title: '单选题顺序练习',
    ids: qByType.single.map((q) => q.id),
    index: 0,
    mode: 'quiz', // 'quiz' | 'memorize'
    sessionAnswers: {}, // { [id]: { selected: Set/Array, submitted: bool, correct: bool } }
    subjMode: 'cloze', // 'full' | 'cloze' | 'mask'
    subjRevealedCount: 0,
    noteOpen: false,
  };

  // Current Exam State
  let exam = {
    active: false,
    finished: false,
    title: '',
    ids: [],
    index: 0,
    answers: {}, // { [id]: string }
    subjScores: {}, // { [id]: number }
    pointsMap: {}, // { [id]: number }
    totalSeconds: 0,
    remainingSeconds: 0,
    timerHandle: null,
  };

  // Review/Search Tab State
  let review = {
    subTab: 'search', // 'search' | 'wrong' | 'fav'
    query: '',
    typeFilter: 'all',
  };

  // ===== Helpers =====
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 1900);
  }

  function applyThemeAndFont() {
    document.documentElement.setAttribute('data-theme', state.settings.theme);
    document.documentElement.setAttribute('data-font', state.settings.font);
    const isDark = state.settings.theme === 'dark';
    $('#icon-moon').classList.toggle('hidden', isDark);
    $('#icon-sun').classList.toggle('hidden', !isDark);
  }

  function getStats() {
    const total = BANK.questions.length;
    let mastered = 0;
    let attempted = 0;
    let totalRight = 0;
    let totalWrong = 0;
    for (const q of BANK.questions) {
      const p = state.progress[q.id];
      if (p) {
        attempted++;
        if (p.status === 'mastered') mastered++;
        totalRight += p.right || 0;
        totalWrong += p.wrong || 0;
      }
    }
    const accuracy = totalRight + totalWrong > 0
      ? Math.round((totalRight / (totalRight + totalWrong)) * 100)
      : 0;
    const wrongCount = Object.keys(state.wrongBook).length;
    const favCount = Object.keys(state.favorites).length;
    return { total, mastered, attempted, accuracy, wrongCount, favCount };
  }

  function getTypeMastered(type) {
    return qByType[type].filter((q) => state.progress[q.id]?.status === 'mastered').length;
  }

  function recordResult(qId, isCorrect, explicitStatus = null) {
    const prev = state.progress[qId] || { status: 'learning', right: 0, wrong: 0 };
    if (isCorrect) {
      prev.right = (prev.right || 0) + 1;
      prev.status = explicitStatus || 'mastered';
      if (state.settings.autoRemoveWrong && state.wrongBook[qId]) {
        delete state.wrongBook[qId];
      }
    } else {
      prev.wrong = (prev.wrong || 0) + 1;
      prev.status = explicitStatus || 'wrong';
      state.wrongBook[qId] = (state.wrongBook[qId] || 0) + 1;
    }
    state.progress[qId] = prev;
    saveState();
  }

  // ===== Modal Helpers =====
  function openModal(title, htmlContent) {
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = htmlContent;
    $('#modal-backdrop').classList.remove('hidden');
  }

  function closeModal() {
    $('#modal-backdrop').classList.add('hidden');
  }

  $('#modal-close').addEventListener('click', closeModal);
  $('#modal-backdrop').addEventListener('click', (e) => {
    if (e.target === $('#modal-backdrop')) closeModal();
  });

  // ===== Navigation & Header =====
  function switchTab(tab) {
    activeTab = tab;
    $$('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  $$('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#btn-theme').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    saveState();
    applyThemeAndFont();
  });

  $('#btn-settings').addEventListener('click', openSettingsModal);

  function updateHeader(title, subtitle, showBack = false) {
    $('#top-title').textContent = title;
    $('#top-subtitle').textContent = subtitle;
    $('#btn-back').classList.toggle('hidden', !showBack);
  }

  $('#btn-back').addEventListener('click', () => {
    if (activeTab === 'exam' && exam.active && !exam.finished) {
      if (!confirm('模拟考试正在进行中，确定要退出吗？当前作答将不会保存。')) return;
      stopExamTimer();
      exam.active = false;
      render();
      return;
    }
    switchTab('home');
  });

  // ===== Start Study Session Helper =====
  function startStudy({ title, ids, mode = 'quiz', index = 0 }) {
    if (!ids || ids.length === 0) {
      showToast('当前分类暂无题目');
      return;
    }
    study = {
      title,
      ids,
      index: Math.max(0, Math.min(index, ids.length - 1)),
      mode,
      sessionAnswers: {},
      subjMode: 'cloze',
      subjRevealedCount: 0,
      noteOpen: false,
    };
    state.lastSession = { title, ids, index: study.index, mode };
    saveState();
    switchTab('study');
  }

  function saveLastSessionIndex() {
    state.lastSession = {
      title: study.title,
      ids: study.ids,
      index: study.index,
      mode: study.mode,
    };
    saveState();
  }

  // ===== Render Router =====
  function render() {
    const main = $('#main-content');
    main.classList.toggle(
      'study-mode-padding',
      activeTab === 'study' || (activeTab === 'exam' && exam.active && !exam.finished)
    );

    if (activeTab === 'home') renderHome(main);
    else if (activeTab === 'study') renderStudy(main);
    else if (activeTab === 'exam') renderExam(main);
    else if (activeTab === 'review') renderReview(main);
  }

  // ===== 1. HOME VIEW =====
  function renderHome(container) {
    const stats = getStats();
    const pct = stats.total ? Math.round((stats.mastered / stats.total) * 100) : 0;
    const radius = 30;
    const circ = 2 * Math.PI * radius;
    const dashOffset = circ * (1 - pct / 100);

    updateHeader('概论期末题库', `${BANK.meta.subtitle} · 共${stats.total}题`, false);

    let resumeHtml = '';
    if (state.lastSession && state.lastSession.ids && state.lastSession.ids.length > 0) {
      const ls = state.lastSession;
      const firstQ = qById.get(ls.ids[0]);
      const isSubjSession = firstQ && (firstQ.type === 'short' || firstQ.type === 'essay');
      const modeLabel = ls.mode === 'memorize' ? '背题模式' : (isSubjSession ? '自测模式' : '刷题模式');
      resumeHtml = `
        <div class="resume-banner" id="btn-resume">
          <div class="resume-banner-text">
            <strong>继续上次：${escHtml(ls.title)}</strong>
            <span>${modeLabel} · 第 ${ls.index + 1} / ${ls.ids.length} 题</span>
          </div>
          <span class="btn btn-primary btn-sm">继续</span>
        </div>
      `;
    }

    const typeCardsHtml = TYPE_ORDER.map((type) => {
      const total = qByType[type].length;
      const mastered = getTypeMastered(type);
      const tPct = total ? Math.round((mastered / total) * 100) : 0;
      const isSubj = type === 'short' || type === 'essay';
      return `
        <div class="type-card">
          <div class="type-card-head">
            <div class="type-card-title">
              <span class="type-badge badge-${type}">${TYPE_LABELS[type]}</span>
              <span>共 ${total} 题</span>
            </div>
            <span style="font-size:0.8rem;color:var(--text-muted)">已掌握 ${mastered}/${total}</span>
          </div>
          <div class="type-progress-bar">
            <div class="type-progress-fill" style="width:${tPct}%"></div>
          </div>
          <div class="type-card-actions">
            <button class="btn btn-primary btn-sm" data-start-type="${type}" data-mode="quiz">
              ${isSubj ? '挖空自测' : '顺序刷题'}
            </button>
            <button class="btn btn-secondary btn-sm" data-start-type="${type}" data-mode="memorize">
              ${isSubj ? '直接背诵' : '背题速览'}
            </button>
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div class="card hero-card">
        <div class="hero-top">
          <div class="hero-info">
            <h2>${escHtml(BANK.meta.title)}</h2>
            <p>${escHtml(BANK.meta.subtitle)}</p>
          </div>
          <div class="progress-ring-wrap">
            <svg width="72" height="72" viewBox="0 0 72 72">
              <circle cx="36" cy="36" r="${radius}" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="6" />
              <circle cx="36" cy="36" r="${radius}" fill="none" stroke="#FFFFFF" stroke-width="6"
                stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${dashOffset}" />
            </svg>
            <div class="progress-ring-text">
              ${pct}%
              <small>已掌握</small>
            </div>
          </div>
        </div>
        <div class="kpi-grid">
          <div class="kpi-item">
            <span class="kpi-val">${stats.mastered}</span>
            <span class="kpi-label">已掌握</span>
          </div>
          <div class="kpi-item">
            <span class="kpi-val">${stats.accuracy}%</span>
            <span class="kpi-label">正确率</span>
          </div>
          <div class="kpi-item">
            <span class="kpi-val">${stats.wrongCount}</span>
            <span class="kpi-label">错题本</span>
          </div>
          <div class="kpi-item">
            <span class="kpi-val">${stats.favCount}</span>
            <span class="kpi-label">收藏夹</span>
          </div>
        </div>
      </div>

      ${resumeHtml}

      <div class="section-heading">快捷专项练习</div>
      <div class="quick-actions">
        <button class="quick-chip" id="qa-random">
          <div class="quick-icon" style="background:var(--info-soft);color:var(--info)">🔀</div>
          <div>
            <strong>随机乱序刷题</strong>
            <span>客观题打乱顺序</span>
          </div>
        </button>
        <button class="quick-chip" id="qa-unmastered">
          <div class="quick-icon" style="background:var(--success-soft);color:var(--success)">🎯</div>
          <div>
            <strong>专攻未掌握题</strong>
            <span>跳过已熟题目</span>
          </div>
        </button>
        <button class="quick-chip" id="qa-wrong">
          <div class="quick-icon" style="background:var(--danger-soft);color:var(--danger)">📕</div>
          <div>
            <strong>错题集中消灭</strong>
            <span>当前 ${stats.wrongCount} 道错题</span>
          </div>
        </button>
        <button class="quick-chip" id="qa-fav">
          <div class="quick-icon" style="background:var(--warning-soft);color:var(--warning)">⭐</div>
          <div>
            <strong>收藏夹专练</strong>
            <span>当前 ${stats.favCount} 道收藏</span>
          </div>
        </button>
      </div>

      <div class="section-heading">按题型分类背诵</div>
      ${typeCardsHtml}
    `;

    // Bind Home Events
    const resumeBtn = $('#btn-resume', container);
    if (resumeBtn) {
      resumeBtn.addEventListener('click', () => {
        const ls = state.lastSession;
        startStudy({ title: ls.title, ids: ls.ids, mode: ls.mode, index: ls.index });
      });
    }

    $$('[data-start-type]', container).forEach((btn) => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.startType;
        const mode = btn.dataset.mode;
        const ids = qByType[type].map((q) => q.id);
        startStudy({
          title: `${TYPE_LABELS[type]}${mode === 'memorize' ? '背诵' : '练习'}`,
          ids,
          mode,
          index: 0,
        });
      });
    });

    $('#qa-random', container).addEventListener('click', () => {
      const objIds = [...qByType.single, ...qByType.multi].map((q) => q.id);
      startStudy({ title: '客观题随机乱序', ids: shuffle(objIds), mode: 'quiz', index: 0 });
    });

    $('#qa-unmastered', container).addEventListener('click', () => {
      const ids = BANK.questions
        .filter((q) => state.progress[q.id]?.status !== 'mastered')
        .map((q) => q.id);
      if (ids.length === 0) {
        showToast('太强了！所有题目都已掌握 🎉');
        return;
      }
      startStudy({ title: '未掌握题目专攻', ids, mode: 'quiz', index: 0 });
    });

    $('#qa-wrong', container).addEventListener('click', () => {
      const ids = Object.keys(state.wrongBook).filter((id) => qById.has(id));
      if (ids.length === 0) {
        showToast('错题本空空如也，继续保持！');
        return;
      }
      startStudy({ title: '错题本集中消灭', ids, mode: 'quiz', index: 0 });
    });

    $('#qa-fav', container).addEventListener('click', () => {
      const ids = Object.keys(state.favorites).filter((id) => qById.has(id));
      if (ids.length === 0) {
        showToast('还没有收藏的题目哦');
        return;
      }
      startStudy({ title: '收藏夹专练', ids, mode: 'quiz', index: 0 });
    });
  }

  // ===== 2. STUDY / QUIZ VIEW =====
  function renderStudy(container) {
    if (!study.ids.length) {
      container.innerHTML = '<div class="empty-state">暂无题目，请从首页选择题型开始练习。</div>';
      return;
    }

    const qId = study.ids[study.index];
    const q = qById.get(qId);
    const isFav = !!state.favorites[qId];
    const isSubj = q.type === 'short' || q.type === 'essay';
    const pct = Math.round(((study.index + 1) / study.ids.length) * 100);
    const prog = state.progress[qId];
    const noteText = state.notes[qId] || '';

    updateHeader(study.title, `第 ${study.index + 1} / ${study.ids.length} 题`, true);

    let bodyHtml = '';
    if (!isSubj) {
      bodyHtml = renderObjectiveBody(q);
    } else {
      bodyHtml = renderSubjectiveBody(q);
    }

    const statusBadge = prog?.status === 'mastered'
      ? '<span style="color:var(--success);font-weight:600">✓ 已掌握</span>'
      : state.wrongBook[qId]
        ? `<span style="color:var(--danger);font-weight:600">错 ${state.wrongBook[qId]} 次</span>`
        : '';

    container.innerHTML = `
      <div class="study-toolbar">
        <div class="mode-pill">
          <button class="${study.mode === 'quiz' ? 'active' : ''}" data-set-mode="quiz">
            ${isSubj ? '自测模式' : '刷题模式'}
          </button>
          <button class="${study.mode === 'memorize' ? 'active' : ''}" data-set-mode="memorize">
            背题模式
          </button>
        </div>
        <div style="display:flex;align-items:center;gap:6px">
          ${statusBadge}
          <button id="btn-fav" class="icon-btn ${isFav ? 'active-star' : ''}" aria-label="收藏题目" title="收藏/取消收藏">
            <svg viewBox="0 0 24 24" width="21" height="21" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          </button>
        </div>
      </div>

      <div class="study-progress-track">
        <div class="study-progress-fill" style="width:${pct}%"></div>
      </div>

      <div class="question-card" id="swipe-area">
        <div class="q-meta">
          <div class="q-meta-left">
            <span class="type-badge badge-${q.type}">${TYPE_LABELS[q.type]}</span>
            <span>原题号 #${q.num}</span>
          </div>
          <span style="font-size:0.78rem;color:var(--text-muted)">左右滑动切题</span>
        </div>

        <p class="q-stem">${escHtml(q.stem)}</p>

        ${q.note ? `<div class="q-note-banner">提示：${escHtml(q.note)}</div>` : ''}

        ${bodyHtml}
      </div>

      <div class="note-card">
        <button class="note-toggle" id="btn-toggle-note">
          <span>📝 我的助记口诀 / 笔记 ${noteText ? '(已记录)' : ''}</span>
          <span>${study.noteOpen ? '收起' : '展开'}</span>
        </button>
        <div class="${study.noteOpen ? '' : 'hidden'}" id="note-editor-wrap">
          <textarea id="note-input" class="note-textarea" placeholder="写下你的记忆口诀、关键词联想或易错点，自动保存...">${escHtml(noteText)}</textarea>
        </div>
      </div>

      <div class="study-bottom-bar">
        <button class="btn btn-secondary btn-sm" id="btn-prev" ${study.index === 0 ? 'disabled style="opacity:0.45"' : ''}>
          ← 上一题
        </button>
        <button class="sheet-trigger" id="btn-sheet">
          答题卡 ${study.index + 1}/${study.ids.length}
        </button>
        <button class="btn btn-primary btn-sm" id="btn-next">
          ${study.index === study.ids.length - 1 ? '完成练习' : '下一题 →'}
        </button>
      </div>
    `;

    bindStudyEvents(container, q, isSubj);
  }

  function renderObjectiveBody(q) {
    const rec = study.sessionAnswers[q.id] || { selected: [], submitted: false, correct: false };
    const isMemorize = study.mode === 'memorize';
    const showResult = isMemorize || rec.submitted;
    const ansSet = new Set(q.answer.split(''));
    const selSet = new Set(rec.selected);

    const optsHtml = q.options.map((opt) => {
      let cls = 'option-item';
      if (showResult) {
        if (ansSet.has(opt.key) && (isMemorize || selSet.has(opt.key))) {
          cls += ' correct';
        } else if (!isMemorize && selSet.has(opt.key) && !ansSet.has(opt.key)) {
          cls += ' wrong';
        } else if (!isMemorize && ansSet.has(opt.key) && !selSet.has(opt.key)) {
          cls += q.type === 'multi' ? ' missed' : ' correct';
        }
      } else if (selSet.has(opt.key)) {
        cls += ' selected';
      }
      return `
        <button class="${cls}" data-opt="${opt.key}">
          <span class="opt-key">${opt.key}</span>
          <span>${escHtml(opt.text)}</span>
        </button>
      `;
    }).join('');

    let actionHtml = '';
    if (!isMemorize && q.type === 'multi' && !rec.submitted) {
      actionHtml = `
        <button class="btn btn-primary btn-block" id="btn-submit-multi" style="margin-top:14px" ${rec.selected.length === 0 ? 'disabled style="opacity:0.5;margin-top:14px"' : ''}>
          确认提交（已选 ${rec.selected.join('') || '无'}）
        </button>
      `;
    }

    let feedbackHtml = '';
    if (isMemorize) {
      feedbackHtml = `
        <div class="answer-feedback mem">
          <span>正确答案：<strong style="color:var(--success);font-size:1rem">${q.answer}</strong></span>
          <button class="btn btn-soft btn-sm" id="btn-mark-mastered">标记已熟 ✓</button>
        </div>
      `;
    } else if (rec.submitted) {
      if (rec.correct) {
        feedbackHtml = `
          <div class="answer-feedback ok">
            <strong>✓ 回答正确！答案：${q.answer}</strong>
            <button class="btn btn-sm btn-secondary" id="btn-redo-q">重做</button>
          </div>
        `;
      } else {
        feedbackHtml = `
          <div class="answer-feedback err">
            <div>
              <strong>✗ 回答错误</strong> · 你的选择：${rec.selected.join('') || '无'}<br/>
              <span>正确答案：<strong>${q.answer}</strong>（已加入错题本）</span>
            </div>
            <button class="btn btn-sm btn-secondary" id="btn-redo-q">重做</button>
          </div>
        `;
      }
    }

    return `<div class="option-list">${optsHtml}</div>${actionHtml}${feedbackHtml}`;
  }

  function buildClozeHtml(text, keywords) {
    if (!keywords || keywords.length === 0) return escHtml(text);
    // Sort longest first so overlapping phrases match cleanly
    const sorted = [...keywords].sort((a, b) => b.length - a.length);
    const escaped = sorted.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const regex = new RegExp(`(${escaped.join('|')})`, 'g');
    const parts = text.split(regex);
    const kwSet = new Set(sorted);
    return parts.map((part) => {
      if (kwSet.has(part)) {
        return `<span class="cloze-blank" data-cloze="1">${escHtml(part)}</span>`;
      }
      return escHtml(part);
    }).join('');
  }

  function renderSubjectiveBody(q) {
    const effectiveMode = study.mode === 'memorize' ? 'full' : study.subjMode;
    const paras = q.answerParagraphs || [q.answer];

    const subTabsHtml = study.mode === 'memorize' ? '' : `
      <div class="subj-controls">
        <button class="subj-tab ${effectiveMode === 'cloze' ? 'active' : ''}" data-subj-mode="cloze">关键词挖空</button>
        <button class="subj-tab ${effectiveMode === 'mask' ? 'active' : ''}" data-subj-mode="mask">逐条自测</button>
        <button class="subj-tab ${effectiveMode === 'full' ? 'active' : ''}" data-subj-mode="full">完整答案</button>
      </div>
    `;

    let contentHtml = '';
    if (effectiveMode === 'full') {
      contentHtml = `
        <div class="subj-answer-box">
          ${paras.map((p) => `<p class="subj-para">${escHtml(p)}</p>`).join('')}
        </div>
      `;
    } else if (effectiveMode === 'cloze') {
      contentHtml = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:0.78rem;color:var(--text-muted)">
          <span>点击红色色块核对关键词</span>
          <button class="btn btn-secondary btn-sm" id="btn-toggle-all-cloze" style="padding:4px 10px;font-size:0.75rem">全部显示/遮罩</button>
        </div>
        <div class="subj-answer-box">
          ${paras.map((p) => `<p class="subj-para">${buildClozeHtml(p, q.keywords)}</p>`).join('')}
        </div>
      `;
    } else {
      // mask mode: reveal paragraph by paragraph
      const shown = study.subjRevealedCount;
      if (shown === 0) {
        contentHtml = `
          <div class="subj-hidden-mask" id="btn-reveal-next">
            <p>先在脑中默背答题要点（共 ${paras.length} 段）</p>
            <div style="display:flex;gap:8px;justify-content:center">
              <span class="btn btn-primary btn-sm">显示第 1 段</span>
              <span class="btn btn-secondary btn-sm" id="btn-reveal-all">显示全部</span>
            </div>
          </div>
        `;
      } else {
        const revealedHtml = paras.slice(0, shown)
          .map((p) => `<p class="subj-para">${escHtml(p)}</p>`).join('');
        const moreBtn = shown < paras.length
          ? `<div style="display:flex;gap:8px;margin-top:10px">
               <button class="btn btn-primary btn-sm" style="flex:1" id="btn-reveal-next">显示下一段 (${shown}/${paras.length})</button>
               <button class="btn btn-secondary btn-sm" id="btn-reveal-all">全部显示</button>
             </div>`
          : `<div style="margin-top:10px;text-align:right">
               <button class="btn btn-secondary btn-sm" id="btn-hide-all">重新遮罩</button>
             </div>`;
        contentHtml = `<div class="subj-answer-box">${revealedHtml}</div>${moreBtn}`;
      }
    }

    const gradeHtml = `
      <div class="self-grade-row">
        <button class="btn btn-danger-soft btn-sm" data-self-grade="wrong">没记住</button>
        <button class="btn btn-warning btn-sm" data-self-grade="learning">有点模糊</button>
        <button class="btn btn-success btn-sm" data-self-grade="mastered">已背熟 ✓</button>
      </div>
    `;

    return `${subTabsHtml}${contentHtml}${gradeHtml}`;
  }

  function bindStudyEvents(container, q, isSubj) {
    // Mode switch
    $$('[data-set-mode]', container).forEach((btn) => {
      btn.addEventListener('click', () => {
        study.mode = btn.dataset.setMode;
        saveLastSessionIndex();
        renderStudy(container);
      });
    });

    // Favorite toggle
    $('#btn-fav', container).addEventListener('click', () => {
      if (state.favorites[q.id]) {
        delete state.favorites[q.id];
        showToast('已取消收藏');
      } else {
        state.favorites[q.id] = true;
        showToast('已加入收藏夹 ★');
      }
      saveState();
      renderStudy(container);
    });

    // Objective options
    if (!isSubj) {
      const rec = study.sessionAnswers[q.id] || { selected: [], submitted: false, correct: false };
      $$('[data-opt]', container).forEach((btn) => {
        btn.addEventListener('click', () => {
          if (study.mode === 'memorize' || rec.submitted) return;
          const key = btn.dataset.opt;
          if (q.type === 'single') {
            const isCorrect = key === q.answer;
            study.sessionAnswers[q.id] = { selected: [key], submitted: true, correct: isCorrect };
            recordResult(q.id, isCorrect);
            renderStudy(container);
            if (isCorrect && state.settings.autoNext && study.index < study.ids.length - 1) {
              setTimeout(() => {
                if (activeTab === 'study' && study.ids[study.index] === q.id) {
                  goStudyDelta(1);
                }
              }, 420);
            }
          } else {
            // multi-choice toggle
            const set = new Set(rec.selected);
            if (set.has(key)) set.delete(key);
            else set.add(key);
            study.sessionAnswers[q.id] = {
              selected: Array.from(set).sort(),
              submitted: false,
              correct: false,
            };
            renderStudy(container);
          }
        });
      });

      const subMultiBtn = $('#btn-submit-multi', container);
      if (subMultiBtn) {
        subMultiBtn.addEventListener('click', () => {
          const cur = study.sessionAnswers[q.id];
          if (!cur || cur.selected.length === 0) return;
          const chosen = cur.selected.join('');
          const isCorrect = chosen === q.answer;
          cur.submitted = true;
          cur.correct = isCorrect;
          recordResult(q.id, isCorrect);
          renderStudy(container);
          if (isCorrect && state.settings.autoNext && study.index < study.ids.length - 1) {
            setTimeout(() => {
              if (activeTab === 'study' && study.ids[study.index] === q.id) {
                goStudyDelta(1);
              }
            }, 520);
          }
        });
      }

      const redoBtn = $('#btn-redo-q', container);
      if (redoBtn) {
        redoBtn.addEventListener('click', () => {
          delete study.sessionAnswers[q.id];
          renderStudy(container);
        });
      }

      const markMasterBtn = $('#btn-mark-mastered', container);
      if (markMasterBtn) {
        markMasterBtn.addEventListener('click', () => {
          recordResult(q.id, true, 'mastered');
          showToast('已标记掌握 ✓');
          if (study.index < study.ids.length - 1) goStudyDelta(1);
          else renderStudy(container);
        });
      }
    } else {
      // Subjective sub-modes
      $$('[data-subj-mode]', container).forEach((btn) => {
        btn.addEventListener('click', () => {
          study.subjMode = btn.dataset.subjMode;
          study.subjRevealedCount = 0;
          renderStudy(container);
        });
      });

      $$('[data-cloze]', container).forEach((el) => {
        el.addEventListener('click', () => el.classList.toggle('revealed'));
      });

      const toggleClozeBtn = $('#btn-toggle-all-cloze', container);
      if (toggleClozeBtn) {
        toggleClozeBtn.addEventListener('click', () => {
          const blanks = $$('[data-cloze]', container);
          const anyHidden = blanks.some((b) => !b.classList.contains('revealed'));
          blanks.forEach((b) => b.classList.toggle('revealed', anyHidden));
        });
      }

      const revealAllBtn = $('#btn-reveal-all', container);
      if (revealAllBtn) {
        revealAllBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          study.subjRevealedCount = (q.answerParagraphs || [q.answer]).length;
          renderStudy(container);
        });
      }

      const revealNextBtn = $('#btn-reveal-next', container);
      if (revealNextBtn) {
        revealNextBtn.addEventListener('click', () => {
          study.subjRevealedCount++;
          renderStudy(container);
        });
      }

      const hideAllBtn = $('#btn-hide-all', container);
      if (hideAllBtn) {
        hideAllBtn.addEventListener('click', () => {
          study.subjRevealedCount = 0;
          renderStudy(container);
        });
      }

      $$('[data-self-grade]', container).forEach((btn) => {
        btn.addEventListener('click', () => {
          const g = btn.dataset.selfGrade;
          if (g === 'mastered') {
            recordResult(q.id, true, 'mastered');
            showToast('太棒了，已标记背熟 ✓');
          } else if (g === 'learning') {
            state.progress[q.id] = { ...(state.progress[q.id] || { right: 0, wrong: 0 }), status: 'learning' };
            saveState();
            showToast('已标记巩固中，稍后再背一遍');
          } else {
            recordResult(q.id, false, 'wrong');
            showToast('已加入错题本，重点背诵！');
          }
          if (study.index < study.ids.length - 1) goStudyDelta(1);
          else renderStudy(container);
        });
      });
    }

    // Personal Note
    $('#btn-toggle-note', container).addEventListener('click', () => {
      study.noteOpen = !study.noteOpen;
      renderStudy(container);
    });
    const noteInput = $('#note-input', container);
    if (noteInput) {
      noteInput.addEventListener('input', () => {
        const val = noteInput.value.trim();
        if (val) state.notes[q.id] = val;
        else delete state.notes[q.id];
        saveState();
      });
    }

    // Prev / Next / Sheet
    $('#btn-prev', container).addEventListener('click', () => goStudyDelta(-1));
    $('#btn-next', container).addEventListener('click', () => {
      if (study.index === study.ids.length - 1) {
        showToast('本组题目已全部刷完 🎉');
        switchTab('home');
      } else {
        goStudyDelta(1);
      }
    });
    $('#btn-sheet', container).addEventListener('click', openStudySheet);

    // Touch swipe left/right
    const swipeArea = $('#swipe-area', container);
    let sx = 0, sy = 0;
    swipeArea.addEventListener('touchstart', (e) => {
      sx = e.changedTouches[0].clientX;
      sy = e.changedTouches[0].clientY;
    }, { passive: true });
    swipeArea.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 58 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        if (dx < 0 && study.index < study.ids.length - 1) goStudyDelta(1);
        else if (dx > 0 && study.index > 0) goStudyDelta(-1);
      }
    }, { passive: true });
  }

  function goStudyDelta(delta) {
    const next = study.index + delta;
    if (next < 0 || next >= study.ids.length) return;
    study.index = next;
    study.subjRevealedCount = 0;
    study.noteOpen = false;
    saveLastSessionIndex();
    renderStudy($('#main-content'));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openStudySheet() {
    const cells = study.ids.map((id, i) => {
      const rec = study.sessionAnswers[id];
      const prog = state.progress[id];
      let cls = 'sheet-cell';
      if (i === study.index) cls += ' current';
      if (rec?.submitted) {
        cls += rec.correct ? ' done-ok' : ' done-err';
      } else if (prog?.status === 'mastered') {
        cls += ' done-ok';
      } else if (state.wrongBook[id]) {
        cls += ' done-err';
      }
      return `<button class="${cls}" data-jump="${i}">${i + 1}</button>`;
    }).join('');

    openModal('答题卡（点击题号跳转）', `
      <div class="sheet-legend">
        <span><i class="legend-dot" style="background:var(--success)"></i>已掌握/答对</span>
        <span><i class="legend-dot" style="background:var(--danger)"></i>错题</span>
        <span><i class="legend-dot" style="background:var(--border)"></i>未做</span>
      </div>
      <div class="sheet-grid">${cells}</div>
    `);

    $$('[data-jump]', $('#modal-body')).forEach((btn) => {
      btn.addEventListener('click', () => {
        study.index = Number(btn.dataset.jump);
        study.subjRevealedCount = 0;
        saveLastSessionIndex();
        closeModal();
        renderStudy($('#main-content'));
      });
    });
  }

  // ===== 3. MOCK EXAM VIEW =====
  function stopExamTimer() {
    if (exam.timerHandle) {
      clearInterval(exam.timerHandle);
      exam.timerHandle = null;
    }
  }

  function formatTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function startMockExam({ title, singleN, multiN, shortN, essayN, minutes }) {
    stopExamTimer();
    const sIds = shuffle(qByType.single).slice(0, singleN).map((q) => q.id);
    const mIds = shuffle(qByType.multi).slice(0, multiN).map((q) => q.id);
    const shIds = shuffle(qByType.short).slice(0, shortN).map((q) => q.id);
    const eIds = shuffle(qByType.essay).slice(0, essayN).map((q) => q.id);
    const allIds = [...sIds, ...mIds, ...shIds, ...eIds];
    if (allIds.length === 0) {
      showToast('请至少选择 1 道题目');
      return;
    }

    // Assign weights summing cleanly to 100
    const rawWeights = {};
    let weightSum = 0;
    sIds.forEach((id) => { rawWeights[id] = 1; weightSum += 1; });
    mIds.forEach((id) => { rawWeights[id] = 2; weightSum += 2; });
    shIds.forEach((id) => { rawWeights[id] = 6; weightSum += 6; });
    eIds.forEach((id) => { rawWeights[id] = 10; weightSum += 10; });

    const pointsMap = {};
    allIds.forEach((id) => {
      pointsMap[id] = Number(((rawWeights[id] / weightSum) * 100).toFixed(1));
    });

    exam = {
      active: true,
      finished: false,
      title,
      ids: allIds,
      index: 0,
      answers: {},
      subjScores: {},
      pointsMap,
      totalSeconds: minutes * 60,
      remainingSeconds: minutes * 60,
      timerHandle: null,
    };

    exam.timerHandle = setInterval(() => {
      exam.remainingSeconds--;
      const tEl = $('#exam-timer-val');
      if (tEl) tEl.textContent = formatTime(Math.max(0, exam.remainingSeconds));
      if (exam.remainingSeconds <= 0) {
        submitExam();
      }
    }, 1000);

    render();
  }

  function submitExam() {
    stopExamTimer();
    exam.finished = true;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderExam(container) {
    if (!exam.active) {
      updateHeader('模拟考试', '真实计时 · 自动批改客观题', false);
      container.innerHTML = `
        <div class="exam-preset-card">
          <h3>📝 标准期末仿真卷</h3>
          <p>随机抽取：30道单选 + 15道多选 + 2道简答 + 1道论述 · 限时 60 分钟</p>
          <button class="btn btn-primary btn-block" id="preset-standard">开始标准模拟考</button>
        </div>

        <div class="exam-preset-card">
          <h3>⚡ 客观题极速冲刺卷</h3>
          <p>随机抽取：40道单选 + 20道多选 · 限时 30 分钟 · 全自动判分</p>
          <button class="btn btn-soft btn-block" id="preset-fast">开始客观题冲刺</button>
        </div>

        <div class="exam-preset-card">
          <h3>🎛️ 自定义组卷</h3>
          <p>自由设定各题型数量与考试时长</p>
          <div class="custom-exam-grid">
            <div class="field-group">
              <label>单选题 (0-300)</label>
              <input type="number" id="ce-single" value="20" min="0" max="300" />
            </div>
            <div class="field-group">
              <label>多选题 (0-150)</label>
              <input type="number" id="ce-multi" value="10" min="0" max="150" />
            </div>
            <div class="field-group">
              <label>简答题 (0-6)</label>
              <input type="number" id="ce-short" value="1" min="0" max="6" />
            </div>
            <div class="field-group">
              <label>论述题 (0-6)</label>
              <input type="number" id="ce-essay" value="1" min="0" max="6" />
            </div>
          </div>
          <div class="field-group" style="margin-bottom:12px">
            <label>考试时长（分钟）</label>
            <input type="number" id="ce-mins" value="40" min="5" max="180" />
          </div>
          <button class="btn btn-secondary btn-block" id="preset-custom">生成自定义试卷</button>
        </div>
      `;

      $('#preset-standard', container).addEventListener('click', () =>
        startMockExam({ title: '标准期末仿真卷', singleN: 30, multiN: 15, shortN: 2, essayN: 1, minutes: 60 })
      );
      $('#preset-fast', container).addEventListener('click', () =>
        startMockExam({ title: '客观题极速冲刺卷', singleN: 40, multiN: 20, shortN: 0, essayN: 0, minutes: 30 })
      );
      $('#preset-custom', container).addEventListener('click', () => {
        const singleN = Math.min(300, Math.max(0, Number($('#ce-single').value) || 0));
        const multiN = Math.min(150, Math.max(0, Number($('#ce-multi').value) || 0));
        const shortN = Math.min(6, Math.max(0, Number($('#ce-short').value) || 0));
        const essayN = Math.min(6, Math.max(0, Number($('#ce-essay').value) || 0));
        const minutes = Math.min(180, Math.max(5, Number($('#ce-mins').value) || 30));
        startMockExam({ title: '自定义模拟卷', singleN, multiN, shortN, essayN, minutes });
      });
      return;
    }

    if (exam.finished) {
      renderExamReport(container);
      return;
    }

    // Active exam taking UI
    const qId = exam.ids[exam.index];
    const q = qById.get(qId);
    const isSubj = q.type === 'short' || q.type === 'essay';
    const curAns = exam.answers[qId] || '';
    const answeredCount = Object.keys(exam.answers).filter((k) => exam.answers[k]).length;

    updateHeader(exam.title, `已答 ${answeredCount} / ${exam.ids.length} 题`, true);

    let inputHtml = '';
    if (!isSubj) {
      const selSet = new Set(curAns.split(''));
      inputHtml = `
        <div class="option-list">
          ${q.options.map((opt) => `
            <button class="option-item ${selSet.has(opt.key) ? 'selected' : ''}" data-exam-opt="${opt.key}">
              <span class="opt-key">${opt.key}</span>
              <span>${escHtml(opt.text)}</span>
            </button>
          `).join('')}
        </div>
      `;
    } else {
      inputHtml = `
        <textarea id="exam-subj-input" class="note-textarea" style="min-height:140px" placeholder="在此默写答题要点（交卷后将展示参考答案供核对自评）...">${escHtml(curAns)}</textarea>
      `;
    }

    container.innerHTML = `
      <div class="exam-timer-bar">
        <span>⏱ 剩余时间 <span class="timer-text" id="exam-timer-val">${formatTime(exam.remainingSeconds)}</span></span>
        <button class="btn btn-primary btn-sm" id="btn-submit-exam">交卷</button>
      </div>

      <div class="question-card">
        <div class="q-meta">
          <div class="q-meta-left">
            <span class="type-badge badge-${q.type}">${TYPE_LABELS[q.type]}</span>
            <span>第 ${exam.index + 1} / ${exam.ids.length} 题</span>
          </div>
          <span style="font-size:0.78rem;color:var(--text-muted)">约 ${exam.pointsMap[qId]} 分</span>
        </div>
        <p class="q-stem">${escHtml(q.stem)}</p>
        ${inputHtml}
      </div>

      <div class="study-bottom-bar">
        <button class="btn btn-secondary btn-sm" id="exam-prev" ${exam.index === 0 ? 'disabled style="opacity:0.45"' : ''}>← 上一题</button>
        <button class="sheet-trigger" id="exam-sheet">答题卡 ${answeredCount}/${exam.ids.length}</button>
        <button class="btn btn-primary btn-sm" id="exam-next">${exam.index === exam.ids.length - 1 ? '交卷' : '下一题 →'}</button>
      </div>
    `;

    if (!isSubj) {
      $$('[data-exam-opt]', container).forEach((btn) => {
        btn.addEventListener('click', () => {
          const key = btn.dataset.examOpt;
          if (q.type === 'single') {
            exam.answers[qId] = key;
          } else {
            const set = new Set((exam.answers[qId] || '').split('').filter(Boolean));
            if (set.has(key)) set.delete(key);
            else set.add(key);
            exam.answers[qId] = Array.from(set).sort().join('');
          }
          renderExam(container);
        });
      });
    } else {
      $('#exam-subj-input', container).addEventListener('input', (e) => {
        exam.answers[qId] = e.target.value;
      });
    }

    $('#btn-submit-exam', container).addEventListener('click', () => {
      const unanswered = exam.ids.length - answeredCount;
      const msg = unanswered > 0 ? `还有 ${unanswered} 道题未作答，确定要交卷吗？` : '确定交卷并查看成绩？';
      if (confirm(msg)) submitExam();
    });

    $('#exam-prev', container).addEventListener('click', () => {
      if (exam.index > 0) { exam.index--; renderExam(container); }
    });
    $('#exam-next', container).addEventListener('click', () => {
      if (exam.index < exam.ids.length - 1) { exam.index++; renderExam(container); }
      else if (confirm('已是最后一题，确定交卷吗？')) submitExam();
    });
    $('#exam-sheet', container).addEventListener('click', () => {
      const cells = exam.ids.map((id, i) => {
        let cls = 'sheet-cell';
        if (i === exam.index) cls += ' current';
        if (exam.answers[id]) cls += ' done-answered';
        return `<button class="${cls}" data-ejump="${i}">${i + 1}</button>`;
      }).join('');
      openModal('考试答题卡', `<div class="sheet-grid">${cells}</div>`);
      $$('[data-ejump]', $('#modal-body')).forEach((b) => {
        b.addEventListener('click', () => {
          exam.index = Number(b.dataset.ejump);
          closeModal();
          renderExam(container);
        });
      });
    });
  }

  function renderExamReport(container) {
    updateHeader('模拟考成绩报告', exam.title, true);

    let objScore = 0;
    let objMax = 0;
    let objRight = 0;
    let objTotal = 0;
    const wrongIds = [];
    const subjIds = [];

    exam.ids.forEach((id) => {
      const q = qById.get(id);
      const pts = exam.pointsMap[id];
      if (q.type === 'single' || q.type === 'multi') {
        objTotal++;
        objMax += pts;
        const userAns = exam.answers[id] || '';
        if (userAns === q.answer) {
          objScore += pts;
          objRight++;
        } else {
          wrongIds.push(id);
        }
      } else {
        subjIds.push(id);
      }
    });

    const elapsed = exam.totalSeconds - Math.max(0, exam.remainingSeconds);

    const wrongHtml = wrongIds.length === 0
      ? '<div class="empty-state" style="padding:18px">🎉 客观题全部答对！</div>'
      : wrongIds.map((id) => {
          const q = qById.get(id);
          return `
            <div class="list-q-card" style="cursor:default">
              <div class="list-q-head">
                <span class="type-badge badge-${q.type}">${TYPE_LABELS[q.type]} #${q.num}</span>
                <span style="color:var(--danger)">你选了：${exam.answers[id] || '未作答'}</span>
              </div>
              <p class="list-q-stem">${escHtml(q.stem)}</p>
              <div style="font-size:0.83rem;color:var(--text-secondary);margin-bottom:6px">
                ${q.options.map((o) => `<div>${o.key}. ${escHtml(o.text)}</div>`).join('')}
              </div>
              <div class="list-q-ans">正确答案：${q.answer}</div>
            </div>
          `;
        }).join('');

    const subjHtml = subjIds.length === 0 ? '' : `
      <div class="section-heading">主观题参考答案核对</div>
      ${subjIds.map((id) => {
        const q = qById.get(id);
        return `
          <div class="card">
            <div class="q-meta">
              <span class="type-badge badge-${q.type}">${TYPE_LABELS[q.type]} #${q.num}</span>
            </div>
            <p class="q-stem" style="font-size:0.96rem">${escHtml(q.stem)}</p>
            ${exam.answers[id] ? `<div style="font-size:0.84rem;color:var(--info);margin-bottom:8px"><strong>你的作答：</strong>${escHtml(exam.answers[id])}</div>` : ''}
            <div class="subj-answer-box" style="font-size:0.86rem">
              ${(q.answerParagraphs || [q.answer]).map((p) => `<p class="subj-para">${escHtml(p)}</p>`).join('')}
            </div>
          </div>
        `;
      }).join('')}
    `;

    container.innerHTML = `
      <div class="card score-hero">
        <div style="font-size:0.84rem;color:var(--text-secondary)">客观题得分</div>
        <div class="score-big">${objScore.toFixed(1)} <span style="font-size:1rem;color:var(--text-muted)">/ ${objMax.toFixed(1)}</span></div>
        <p style="margin:8px 0 14px;font-size:0.86rem;color:var(--text-secondary)">
          客观题答对 ${objRight} / ${objTotal} 题 · 用时 ${formatTime(elapsed)}
        </p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
          ${wrongIds.length > 0 ? `<button class="btn btn-primary btn-sm" id="btn-add-all-wrong">将 ${wrongIds.length} 道错题加入错题本</button>` : ''}
          <button class="btn btn-secondary btn-sm" id="btn-exam-back">返回模拟考首页</button>
        </div>
      </div>

      <div class="section-heading">本次客观题错题解析（${wrongIds.length} 题）</div>
      ${wrongHtml}
      ${subjHtml}
    `;

    const addWrongBtn = $('#btn-add-all-wrong', container);
    if (addWrongBtn) {
      addWrongBtn.addEventListener('click', () => {
        wrongIds.forEach((id) => recordResult(id, false));
        showToast(`已将 ${wrongIds.length} 道错题加入错题本`);
        addWrongBtn.disabled = true;
        addWrongBtn.textContent = '已全部加入错题本 ✓';
      });
    }

    $('#btn-exam-back', container).addEventListener('click', () => {
      exam.active = false;
      exam.finished = false;
      render();
    });
  }

  // ===== 4. REVIEW & SEARCH VIEW =====
  function highlightText(text, kw) {
    const safe = escHtml(text);
    if (!kw) return safe;
    const escapedKw = escHtml(kw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return safe.replace(new RegExp(`(${escapedKw})`, 'gi'), '<mark>$1</mark>');
  }

  function getReviewList() {
    const wrongIds = Object.keys(state.wrongBook).filter((id) => qById.has(id));
    const favIds = Object.keys(state.favorites).filter((id) => qById.has(id));
    if (review.subTab === 'search') {
      const kw = review.query.trim();
      return BANK.questions.filter((q) => {
        if (review.typeFilter !== 'all' && q.type !== review.typeFilter) return false;
        if (!kw) return true;
        const lower = kw.toLowerCase();
        if (q.stem.toLowerCase().includes(lower)) return true;
        if (q.answer && q.answer.toLowerCase().includes(lower)) return true;
        if (q.options && q.options.some((o) => o.text.toLowerCase().includes(lower))) return true;
        return false;
      });
    }
    if (review.subTab === 'wrong') {
      return wrongIds
        .map((id) => qById.get(id))
        .filter((q) => review.typeFilter === 'all' || q.type === review.typeFilter);
    }
    return favIds
      .map((id) => qById.get(id))
      .filter((q) => review.typeFilter === 'all' || q.type === review.typeFilter);
  }

  function renderReviewResults(container) {
    const list = getReviewList();
    const displayList = list.slice(0, 60);
    const kw = review.subTab === 'search' ? review.query.trim() : '';

    const allBtn = $('[data-rfilter="all"]', container);
    if (allBtn) allBtn.textContent = `全部 (${list.length})`;

    const clearBtn = $('#btn-clear-search', container);
    if (clearBtn) clearBtn.classList.toggle('hidden', !review.query);

    const resultsEl = $('#review-results', container);
    if (!resultsEl) return;

    const cardsHtml = displayList.length === 0
      ? `<div class="empty-state">${
          review.subTab === 'wrong' ? '错题本为空，继续加油！' :
          review.subTab === 'fav' ? '还没有收藏任何题目' : '未找到匹配的题目'
        }</div>`
      : displayList.map((q) => {
          const ansPreview = (q.type === 'single' || q.type === 'multi')
            ? `答案：${q.answer}（${q.options.filter((o) => q.answer.includes(o.key)).map((o) => o.text).join('；').slice(0, 60)}）`
            : `答：${q.answer.slice(0, 75)}...`;
          return `
            <div class="list-q-card" data-open-qid="${q.id}">
              <div class="list-q-head">
                <span class="type-badge badge-${q.type}">${TYPE_LABELS[q.type]} #${q.num}</span>
                <span>${state.wrongBook[q.id] ? `错 ${state.wrongBook[q.id]} 次` : (state.favorites[q.id] ? '★ 已收藏' : '点击进入背诵')}</span>
              </div>
              <p class="list-q-stem">${highlightText(q.stem, kw)}</p>
              <div class="list-q-ans">${highlightText(ansPreview, kw)}</div>
            </div>
          `;
        }).join('');

    const moreHint = list.length > 60
      ? `<div class="empty-state" style="padding:12px">已显示前 60 条，共匹配 ${list.length} 题，请输入更精确的关键词缩小范围。</div>`
      : '';

    resultsEl.innerHTML = cardsHtml + moreHint;

    $$('[data-open-qid]', resultsEl).forEach((card) => {
      card.addEventListener('click', () => {
        const qId = card.dataset.openQid;
        const ids = list.map((q) => q.id);
        const idx = ids.indexOf(qId);
        startStudy({
          title: review.subTab === 'wrong' ? '错题复习' : review.subTab === 'fav' ? '收藏复习' : '搜题查看',
          ids,
          mode: review.subTab === 'search' ? 'memorize' : 'quiz',
          index: Math.max(0, idx),
        });
      });
    });
  }

  function renderReview(container) {
    const wrongIds = Object.keys(state.wrongBook).filter((id) => qById.has(id));
    const favIds = Object.keys(state.favorites).filter((id) => qById.has(id));
    const list = getReviewList();

    updateHeader('错题本 · 全局搜题', `错题 ${wrongIds.length} · 收藏 ${favIds.length}`, false);

    container.innerHTML = `
      <div class="subj-controls" style="margin-bottom:12px">
        <button class="subj-tab ${review.subTab === 'search' ? 'active' : ''}" data-rtab="search">🔍 全局搜题</button>
        <button class="subj-tab ${review.subTab === 'wrong' ? 'active' : ''}" data-rtab="wrong">📕 错题本 (${wrongIds.length})</button>
        <button class="subj-tab ${review.subTab === 'fav' ? 'active' : ''}" data-rtab="fav">⭐ 收藏 (${favIds.length})</button>
      </div>

      ${review.subTab === 'search' ? `
        <div class="search-box">
          <input type="text" id="search-input" class="search-input" placeholder="输入题干、选项或答案关键词，秒搜全部462题..." value="${escHtml(review.query)}" autocomplete="off" />
          <button class="search-clear ${review.query ? '' : 'hidden'}" id="btn-clear-search" aria-label="清空搜索">✕</button>
        </div>
      ` : ''}

      <div class="filter-tabs">
        <button class="filter-pill ${review.typeFilter === 'all' ? 'active' : ''}" data-rfilter="all">全部 (${list.length})</button>
        ${TYPE_ORDER.map((t) => `<button class="filter-pill ${review.typeFilter === t ? 'active' : ''}" data-rfilter="${t}">${TYPE_LABELS[t]}</button>`).join('')}
      </div>

      ${(review.subTab === 'wrong' || review.subTab === 'fav') && list.length > 0 ? `
        <div style="display:flex;gap:8px;margin-bottom:12px">
          <button class="btn btn-primary btn-sm" style="flex:1" id="btn-practice-list">
            开始刷这 ${list.length} 道题
          </button>
          <button class="btn btn-secondary btn-sm" style="flex:1" id="btn-mem-list">
            背题速览
          </button>
        </div>
      ` : ''}

      <div id="review-results"></div>
    `;

    renderReviewResults(container);

    $$('[data-rtab]', container).forEach((btn) => {
      btn.addEventListener('click', () => {
        review.subTab = btn.dataset.rtab;
        review.typeFilter = 'all';
        renderReview(container);
      });
    });

    $$('[data-rfilter]', container).forEach((btn) => {
      btn.addEventListener('click', () => {
        review.typeFilter = btn.dataset.rfilter;
        $$('[data-rfilter]', container).forEach((b) =>
          b.classList.toggle('active', b.dataset.rfilter === review.typeFilter)
        );
        renderReviewResults(container);
      });
    });

    const searchInput = $('#search-input', container);
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        review.query = e.target.value;
        renderReviewResults(container);
      });
    }

    const clearBtn = $('#btn-clear-search', container);
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        review.query = '';
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        renderReviewResults(container);
      });
    }

    const practiceBtn = $('#btn-practice-list', container);
    if (practiceBtn) {
      practiceBtn.addEventListener('click', () => {
        startStudy({
          title: review.subTab === 'wrong' ? '错题本重刷' : '收藏夹刷题',
          ids: getReviewList().map((q) => q.id),
          mode: 'quiz',
          index: 0,
        });
      });
    }

    const memBtn = $('#btn-mem-list', container);
    if (memBtn) {
      memBtn.addEventListener('click', () => {
        startStudy({
          title: review.subTab === 'wrong' ? '错题本背诵' : '收藏夹背诵',
          ids: getReviewList().map((q) => q.id),
          mode: 'memorize',
          index: 0,
        });
      });
    }
  }

  // ===== Settings & Data Backup Modal =====
  function openSettingsModal() {
    openModal('学习设置与数据备份', `
      <div class="setting-row">
        <div class="setting-label">
          <strong>字体大小</strong>
          <span>调整题目与答案的阅读字号</span>
        </div>
        <div class="mode-pill">
          <button class="${state.settings.font === 'small' ? 'active' : ''}" data-font="small">小</button>
          <button class="${state.settings.font === 'medium' ? 'active' : ''}" data-font="medium">标准</button>
          <button class="${state.settings.font === 'large' ? 'active' : ''}" data-font="large">大</button>
        </div>
      </div>

      <div class="setting-row">
        <div class="setting-label">
          <strong>答对自动下一题</strong>
          <span>刷题时答对客观题自动切换</span>
        </div>
        <input type="checkbox" id="set-autonext" ${state.settings.autoNext ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--primary)" />
      </div>

      <div class="setting-row">
        <div class="setting-label">
          <strong>答对自动移出错题本</strong>
          <span>重新答对错题后自动将其移出</span>
        </div>
        <input type="checkbox" id="set-autoremove" ${state.settings.autoRemoveWrong ? 'checked' : ''} style="width:20px;height:20px;accent-color:var(--primary)" />
      </div>

      <div class="setting-row">
        <div class="setting-label">
          <strong>学习记录备份 / 恢复</strong>
          <span>导出进度 JSON，换设备或清缓存不丢失</span>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-top:4px;margin-bottom:14px">
        <button class="btn btn-secondary btn-sm" style="flex:1" id="btn-export">导出进度</button>
        <button class="btn btn-secondary btn-sm" style="flex:1" id="btn-import">导入进度</button>
        <input type="file" id="import-file" accept=".json" class="hidden" />
      </div>

      <div style="border-top:1px solid var(--border);padding-top:12px">
        <button class="btn btn-danger-soft btn-block btn-sm" id="btn-reset-all">清空所有刷题记录与错题本</button>
      </div>
    `);

    const body = $('#modal-body');
    $$('[data-font]', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        state.settings.font = btn.dataset.font;
        saveState();
        applyThemeAndFont();
        openSettingsModal();
      });
    });

    $('#set-autonext', body).addEventListener('change', (e) => {
      state.settings.autoNext = e.target.checked;
      saveState();
    });

    $('#set-autoremove', body).addEventListener('change', (e) => {
      state.settings.autoRemoveWrong = e.target.checked;
      saveState();
    });

    $('#btn-export', body).addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `概论题库进度备份_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('已导出进度备份文件');
    });

    $('#btn-import', body).addEventListener('click', () => $('#import-file', body).click());
    $('#import-file', body).addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          state = {
            ...defaultState(),
            ...parsed,
            settings: { ...defaultState().settings, ...(parsed.settings || {}) },
          };
          saveState();
          applyThemeAndFont();
          closeModal();
          render();
          showToast('学习记录已恢复 ✓');
        } catch {
          showToast('备份文件格式无效');
        }
      };
      reader.readAsText(file);
    });

    $('#btn-reset-all', body).addEventListener('click', () => {
      if (confirm('确定要清空所有做题记录、错题本、收藏和笔记吗？此操作不可恢复！')) {
        const keepSettings = state.settings;
        state = defaultState();
        state.settings = keepSettings;
        saveState();
        closeModal();
        render();
        showToast('已重置学习记录');
      }
    });
  }

  // ===== Init =====
  applyThemeAndFont();
  render();

  // Register Service Worker if supported (works on localhost / HTTPS)
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
