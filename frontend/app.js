/**
 * Plagiarism Checker - Frontend Application Logic
 * Vanilla JavaScript, no build step. Talks to the FastAPI backend.
 */

(function () {
  'use strict';

  // ---------- Configuration ----------
  const CONFIG = window.APP_CONFIG || {
    API_BASE_URL: '',
    ADMIN_PASSWORD_HASH: '',
    MAX_FILE_SIZE: 10 * 1024 * 1024,
  };
  const API_BASE = CONFIG.API_BASE_URL.replace(/\/+$/, '');
  const MAX_FILE_SIZE = CONFIG.MAX_FILE_SIZE || 10 * 1024 * 1024;

  // ---------- State ----------
  let state = {
    file: null,
    fileName: '',
    fileSize: 0,
    adminSession: false,
    lastResult: null,
  };

  // ---------- DOM helpers ----------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) Object.entries(attrs).forEach(([k, v]) => {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node[k] = v;
      else if (v !== undefined && v !== null) node.setAttribute(k, v);
    });
    (children || []).forEach((c) => node.appendChild(c));
    return node;
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function showToast(msg, type = 'info') {
    const container = $('#toastContainer');
    if (!container) return;
    const colors = {
      info: 'bg-slate-800 text-white',
      success: 'bg-success-600 text-white',
      error: 'bg-danger-600 text-white',
      warning: 'bg-warning-500 text-white',
    };
    const toast = el('div', { class: 'toast px-4 py-3 rounded-lg shadow-lg ' + (colors[type] || colors.info), 'role': 'alert' });
    toast.textContent = msg;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.transition = 'opacity 0.4s';
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 400);
    }, 4000);
  }

  function formatBytes(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function colorForScore(score) {
    // score is 0-100 similarity percentage
    if (score >= 60) return { text: 'text-danger-600', bar: 'bg-danger-500', label: 'Tinggi', class: 'highlight-high' };
    if (score >= 30) return { text: 'text-warning-600', bar: 'bg-warning-500', label: 'Sedang', class: 'highlight-medium' };
    return { text: 'text-success-600', bar: 'bg-success-500', label: 'Rendah', class: 'highlight-low' };
  }

  // ---------- Tab switching (main) ----------
  function initTabs() {
    const tabs = $$('.tab-btn');
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        tabs.forEach((t) => t.classList.remove('active', 'text-primary-600', 'border-b-2', 'border-primary-600'));
        tabs.forEach((t) => t.classList.add('text-slate-500'));
        tab.classList.add('active', 'text-primary-600', 'border-b-2', 'border-primary-600');
        tab.classList.remove('text-slate-500');
        $('#panelCheck').classList.toggle('hidden', target !== 'check');
        $('#panelAdmin').classList.toggle('hidden', target !== 'admin');
        if (target === 'admin' && state.adminSession) {
          $('#adminAuth').classList.add('hidden');
          $('#adminPanel').classList.remove('hidden');
          loadDocuments();
        }
      });
    });
  }

  // ---------- Text input ----------
  function initTextInput() {
    const input = $('#textInput');
    const count = $('#charCount');
    const clearBtn = $('#clearText');
    input.addEventListener('input', () => {
      const n = input.value.length;
      count.textContent = n + ' karakter';
      if (n > 0) {
        clearBtn.classList.remove('hidden');
        if (state.file) removeFile();
      }
    });
    clearBtn.addEventListener('click', () => {
      input.value = '';
      count.textContent = '0 karakter';
      clearBtn.classList.add('hidden');
      input.focus();
    });
  }

  // ---------- File upload (check tab) ----------
  function initFileUpload() {
    const zone = $('#dropZone');
    const input = $('#fileInput');
    zone.addEventListener('click', () => input.click());
    zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') input.click(); });
    ['dragover', 'dragleave', 'drop'].forEach((ev) => {
      zone.addEventListener(ev, (e) => {
        e.preventDefault();
        zone.classList.toggle('active', ev === 'dragover');
        if (ev === 'drop' && e.dataTransfer && e.dataTransfer.files.length) {
          handleFile(e.dataTransfer.files[0]);
        }
      });
    });
    input.addEventListener('change', () => {
      if (input.files.length) handleFile(input.files[0]);
    });
    $('#removeFile').addEventListener('click', removeFile);
  }

  function handleFile(file) {
    const allowed = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain'];
    const nameOk = /\.(pdf|docx|txt)$/i.test(file.name);
    if (!allowed.includes(file.type) && !nameOk) {
      showToast('Tipe file tidak didukung. Gunakan PDF, DOCX, atau TXT.', 'error');
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      showToast('File melebihi 10MB.', 'error');
      return;
    }
    state.file = file;
    state.fileName = file.name;
    state.fileSize = file.size;
    $('#fileInfo').classList.remove('hidden');
    $('#fileName').textContent = file.name;
    $('#fileSize').textContent = formatBytes(file.size);
    $('#textInput').value = '';
    $('#charCount').textContent = '0 karakter';
    $('#clearText').classList.add('hidden');
    showToast('File siap: ' + file.name, 'success');
  }

  function removeFile() {
    state.file = null;
    state.fileName = '';
    state.fileSize = 0;
    $('#fileInfo').classList.add('hidden');
    const input = $('#fileInput');
    if (input) input.value = '';
    $('#dropZone').classList.remove('active');
  }

  // ---------- Example text ----------
  const EXAMPLE_TEXT = `Kemiripan antara dokumen akademik dan sumber publik adalah masalah yang serius di bidang pendidikan tinggi. Plagiarisme, baik sengaja maupun tidak sengaja, dapat merusak integritas penelitian dan reputasi institusi. Deteksi plagiarisme modern menggunakan algoritma komputasi seperti TF-IDF dan cosine similarity untuk membandingkan teks dokumen dengan basis data jutaan artikel, jurnal, dan sumber web lainnya. Sistem ini mampu mengidentifikasi kalimat yang mirip secara statistik, lalu menampilkan skor persentase kemiripan beserta tautan sumber yang relevan. Selain itu, penggunaan teknik N-gram shingling memungkinkan pencocokan yang lebih toleran terhadap perubahan kosakata dan struktur kalimat, sehingga hasil deteksi menjadi lebih akurat dan andal.

Implementasi sistem deteksi plagiarisme memerlukan kombinasi antara pemrosesan bahasa alami, basis data vektor, dan infrastruktur komputasi cloud. Arsitektur berbasis microservices memungkinkan ekstensibilitas dan skalabilitas sistem yang handal.`;

  function initExample() {
    $('#btnExample').addEventListener('click', () => {
      $('#textInput').value = EXAMPLE_TEXT;
      $('#charCount').textContent = EXAMPLE_TEXT.length + ' karakter';
      $('#clearText').classList.remove('hidden');
      showToast('Teks contoh dimuat.', 'info');
    });
  }

  // ---------- Progress UI ----------
  const STEPS = ['extract', 'search', 'match', 'report'];
  function setStep(active, done) {
    STEPS.forEach((s, i) => {
      const row = document.querySelector(`[data-step="${s}"]`);
      if (!row) return;
      const indicator = row.querySelector('.step-indicator');
      if (i < done) {
        row.classList.remove('text-slate-400');
        row.classList.add('text-success-600');
        indicator.textContent = '✓';
        indicator.classList.add('bg-success-500', 'text-white', 'border-success-500');
      } else if (i === active) {
        row.classList.remove('text-slate-400');
        row.classList.add('text-primary-600');
        indicator.classList.add('bg-primary-500', 'text-white', 'border-primary-500');
      } else {
        row.classList.add('text-slate-400');
        row.classList.remove('text-success-600', 'text-primary-600');
        indicator.classList.remove('bg-success-500', 'text-white', 'border-success-500', 'bg-primary-500', 'border-primary-500');
        indicator.textContent = i + 1;
      }
    });
  }

  function setProgress(percent) {
    $('#progressBar').style.width = percent + '%';
    $('#progressPercent').textContent = Math.round(percent) + '%';
  }

  function showProgress(show) {
    $('#progressCard').classList.toggle('hidden', !show);
    $('#idleState').classList.toggle('hidden', show);
    if (show) {
      setStep(-1, 0);
      setProgress(0);
    }
  }

  // ---------- Run check ----------
  async function runCheck() {
    const text = $('#textInput').value.trim();
    if (state.file && !text) {
      // rely on file
    } else if (!state.file && text.length < 50) {
      showToast('Minimal 50 karakter untuk memulai pemeriksaan.', 'warning');
      return;
    }

    if (!API_BASE) {
      showToast('API_BASE_URL belum dikonfigurasi di index.html. Edit window.APP_CONFIG.', 'error');
      return;
    }

    const btn = $('#btnCheck');
    btn.disabled = true;
    showProgress(true);
    setStep(0, 0);

    const form = new FormData();
    if (text) form.append('text', text);
    if (state.file) form.append('file', state.file);
    form.append('check_local', $('#checkLocal').checked ? 'true' : 'false');
    form.append('check_web', $('#checkWeb').checked ? 'true' : 'false');
    form.append('sensitivity', $('#sensitivity').value);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 180000);
    // Reset stale result from previous check so report always shows current data
    state.lastResult = null;
    try {
      // simulate progress while request is in flight
      const progressTimer = setInterval(() => {
        const current = parseFloat($('#progressBar').style.width || '0');
        setProgress(Math.min(current + 8, 90));
      }, 1200);

      const resp = await fetch(API_BASE + '/api/check', {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });
      clearInterval(progressTimer);
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || 'Gagal memeriksa: HTTP ' + resp.status);
      }
      const data = await resp.json();
      setStep(2, 2);
      setProgress(95);
      state.lastResult = data;
      renderResults(data);
      setStep(3, 4);
      setProgress(100);
      setTimeout(() => showProgress(false), 800);
    } catch (e) {
      setStep(-1, 0);
      showProgress(false);
      if (e.name === 'AbortError') showToast('Permintaan melebihi batas waktu. Coba lagi.', 'error');
      else showToast('Gagal: ' + e.message, 'error');
    } finally {
      btn.disabled = false;
      clearTimeout(timeoutId);
    }
  }

  // ---------- Render results ----------
  function renderResults(data) {
    const section = $('#resultsSection');
    section.classList.remove('hidden');
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('#resultMeta').textContent =
      'Diperiksa ' + new Date().toLocaleString('id-ID') +
      ' • ' + (data.source_count || 0) + ' sumber • sensitivitas ' + (data.sensitivity || 'medium');
    $('#btnDownloadReport').classList.remove('hidden');
    renderSummary(data);
    renderSources(data);
    renderDocument(data);
    renderSideBySide(data);
  }

  function renderSummary(data) {
    const cards = $('#summaryCards');
    cards.innerHTML = '';
    const score = data.total_similarity || 0;
    const c = colorForScore(score);
    const cardsData = [
      { label: 'Skor Kemiripan Total', value: score + '%', sub: c.label, color: c.text, extra: 'sc' + score + '%.' },
      { label: 'Sumber Terdeteksi', value: String(data.source_count || 0), sub: 'sumber serupa', color: 'text-slate-900' },
      { label: 'Kalimat Cocok', value: String(data.matched_sentences || 0), sub: 'dari ' + (data.total_sentences || 0) + ' kalimat', color: 'text-slate-900' },
      { label: 'Jumlah Kalimat', value: String(data.total_sentences || 0), sub: 'panjang teks', color: 'text-slate-900' },
    ];
    cardsData.forEach((it) => {
      cards.appendChild(
        el('div', { class: 'bg-white rounded-2xl border border-slate-200 p-5' }, [
          el('p', { class: 'text-sm text-slate-500' }, [el('span', { text: it.label })]),
          el('p', { class: 'text-3xl font-bold mt-2 ' + it.color }, [el('span', { text: it.value })]),
          el('p', { class: 'text-xs text-slate-400 mt-1' }, [el('span', { text: it.sub })]),
        ])
      );
    });

    // overview content
    const ov = $('#overviewContent');
    const lines = [];
    lines.push('Teks Anda diperiksa terhadap ' + (data.source_count || 0) + ' sumber dan menghasilkan skor kemiripan total ' + score + '%.');
    lines.push('Peringkat: ' + c.label + '.');
    if (data.recommendations && data.recommendations.length) {
      lines.push('Rekomendasi sistem akan ditunjukkan di panel di bawah.');
    }
    ov.innerHTML = lines.map((l) => '<p>' + escapeHtml(l) + '</p>').join('');

    const rec = $('#recommendations');
    rec.innerHTML = '';
    (data.recommendations || []).forEach((r) => {
      rec.appendChild(el('p', { class: 'flex items-start gap-2' }, [
        el('span', { class: 'text-primary-500 mt-0.5', text: '•' }),
        el('span', { text: r }),
      ]));
    });
  }

  function renderSources(data) {
    const list = $('#sourcesList');
    const empty = $('#sourcesEmpty');
    list.innerHTML = '';
    const sources = data.sources || [];
    if (!sources.length) {
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    sources.forEach((s, idx) => {
      const sim = s.similarity || 0;
      const c = colorForScore(sim);
      const item = el('div', { class: 'border border-slate-200 rounded-xl p-4 hover:border-primary-300 transition-colors' }, [
        el('div', { class: 'flex items-start justify-between gap-3' }, [
          el('div', { class: 'flex-1' }, [
            el('a', {
              href: s.url || s.doi || '#',
              target: s.url ? '_blank' : undefined,
              rel: 'noopener',
              class: 'font-semibold text-slate-900 hover:text-primary-600',
            }, [el('span', { text: s.title || s.label || 'Sumber #' + (idx + 1) })]),
            el('p', { class: 'text-sm text-slate-500 mt-1' }, [el('span', { text: s.author ? s.author + ' • ' : '' + s.year ? s.year : 'Sumber: ' + (s.source_name || s.api || 'web') })]),
          ]),
          el('div', { class: 'text-right' }, [
            el('p', { class: 'text-xl font-bold ' + c.text }, [el('span', { text: sim + '%' })]),
            el('p', { class: 'text-xs text-slate-400' }, [el('span', { text: 'kemiripan' })]),
          ]),
        ]),
        el('div', { class: 'mt-3' }, [
          el('div', { class: 'h-2 bg-slate-100 rounded-full overflow-hidden' }, [
            el('div', { class: 'h-full ' + c.bar + ' rounded-full progress-bar', style: 'width:' + sim + '%' }),
          ]),
        ]),
        s.snippet ? el('p', { class: 'text-sm text-slate-600 mt-3 bg-slate-50 rounded-lg p-2 italic', text: '"' + s.snippet + '"' }) : null,
      ]);
      list.appendChild(item);
    });
  }

  function renderDocument(data) {
    const content = $('#documentContent');
    const stats = $('#docStats');
    const highlighted = data.highlighted_text || null;
    if (highlighted && highlighted.html) {
      content.innerHTML = highlighted.html;
    } else if (data.original_text) {
      content.innerHTML = escapeHtml(data.original_text).replace(/\n+/g, '<br><br>');
    } else {
      content.innerHTML = '<p class="text-slate-400">Teks tidak tersedia untuk ditampilkan.</p>';
    }
    stats.textContent = (data.matched_sentences || 0) + ' kalimat cocok dari ' + (data.total_sentences || 0) + ' total';
  }

  function renderSideBySide(data) {
    const orig = $('#sideBySideOriginal');
    const src = $('#sideBySideSource');
    const select = $('#sideBySideSelect');
    orig.innerHTML = escapeHtml(data.original_text || '').replace(/\n+/g, '<br><br>');
    const sources = data.sources || [];
    select.innerHTML = '<option value="">Pilih sumber untuk dibandingkan</option>';
    sources.forEach((s, idx) => {
      const opt = el('option', { value: String(idx), text: s.title || s.label || 'Sumber #' + (idx + 1) + ' (' + (s.similarity || 0) + '%)' });
      select.appendChild(opt);
    });
    select.onchange = () => {
      const i = select.value;
      const title = $('#sideBySideSourceTitle');
      if (i === '') {
        src.innerHTML = '';
        title.textContent = 'Pilih sumber';
        return;
      }
      const s = sources[parseInt(i, 10)];
      title.textContent = s.title || s.label;
      src.innerHTML = s.text
        ? escapeHtml(s.text).replace(/\n+/g, '<br><br>')
        : '<p class="text-slate-400">Teks penuh sumber tidak tersedia. Lihat tautan/DOI di tab Sumber.</p>';
    };
  }

  // ---------- Download report ----------
  function downloadReport() {
    if (!state.lastResult) {
      showToast('Belum ada hasil untuk diunduh.', 'warning');
      return;
    }
    const d = state.lastResult;
    const checkedText = d.original_text || $('#textInput').value || '(tidak ada teks)';
    const parts = [];
    parts.push('LAPORAN PLAGIARISM CHECKER');
    parts.push('===');
    parts.push('Tanggal    : ' + new Date().toLocaleString('id-ID'));
    parts.push('Teks yang diperiksa:');
    parts.push('--- ' + checkedText.slice(0, 200) + (checkedText.length > 200 ? '...' : '') + ' ---');
    parts.push('');
    parts.push('Skor    : ' + (d.total_similarity || 0) + '%');
    parts.push('Sumber  : ' + (d.source_count || 0));
    parts.push('');
    (d.recommendations || []).forEach((r) => parts.push('- ' + r));
    parts.push('');
    parts.push('SOURCES:');
    (d.sources || []).forEach((s, i) => {
      parts.push((i + 1) + '. ' + (s.title || s.label) + ' (' + (s.similarity || 0) + '%)');
      parts.push('   ' + (s.url || s.doi || '') + ' [' + (s.source_name || s.api || '') + ']');
    });
    parts.push('');
    parts.push('DISCLAIMER');
    parts.push('- Laporan ini dihasilkan otomatis oleh Plagiarism Checker open source.');
    parts.push('- Skor kemiripan bersifat indikatif, bukan pengganti pemeriksaan manual.');
    const blob = new Blob([parts.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plagiarism-report-' + Date.now() + '.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ---------- Admin tab ----------
  function initAdmin() {
    $('#btnAdminLogin').addEventListener('click', adminLogin);
    $('#adminPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') adminLogin(); });
    $('#uploadForm').addEventListener('submit', (e) => { e.preventDefault(); adminUpload(); });
    $('#btnRefreshDocs').addEventListener('click', loadDocuments);
    const zone = $('#adminDropZone');
    const input = $('#adminFileInput');
    zone.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      if (input.files.length) {
        $('#adminFileName').textContent = input.files[0].name + ' (' + formatBytes(input.files[0].size) + ')';
        $('#adminFileName').classList.remove('hidden');
      }
    });
  }

  function sha256(str) {
    // simple hex helper is not used for verify; we just send plaintext to backend
    return str;
  }

  async function adminLogin() {
    const pw = $('#adminPassword').value;
    const err = $('#authError');
    err.classList.add('hidden');
    if (!pw) return;
    if (!API_BASE) { showToast('API belum dikonfigurasi.', 'error'); return; }
    try {
      const resp = await fetch(API_BASE + '/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pw }),
      });
      if (!resp.ok) {
        const j = await resp.json().catch(() => ({}));
        err.textContent = j.detail || 'Password salah atau admin tidak dikonfigurasi.';
        err.classList.remove('hidden');
        return;
      }
      const j = await resp.json();
      state.adminSession = true;
      state.adminToken = j.token || '';
      $('#adminAuth').classList.add('hidden');
      $('#adminPanel').classList.remove('hidden');
      showToast('Masuk sebagai admin.', 'success');
      loadDocuments();
    } catch (e) {
      err.textContent = 'Gagal terhubung ke server: ' + e.message;
      err.classList.remove('hidden');
    }
  }

  async function adminHeader() {
    const h = {};
    if (state.adminToken) h['Authorization'] = 'Bearer ' + state.adminToken;
    return h;
  }

  async function adminUpload() {
    if (!API_BASE) { showToast('API belum dikonfigurasi.', 'error'); return; }
    const title = $('#docTitle').value.trim();
    const author = $('#docAuthor').value.trim();
    const year = $('#docYear').value;
    const fileInput = $('#adminFileInput');
    if (!title) { showToast('Judul wajib diisi.', 'warning'); return; }
    if (!fileInput.files.length) { showToast('Pilih file dokumen.', 'warning'); return; }
    const fd = new FormData();
    fd.append('title', title);
    if (author) fd.append('author', author);
    if (year) fd.append('year', year);
    fd.append('is_public', $('#docIsPublic').checked ? 'true' : 'false');
    fd.append('file', fileInput.files[0]);
    try {
      const resp = await fetch(API_BASE + '/api/admin/documents', {
        method: 'POST',
        headers: await adminHeader(),
        body: fd,
      });
      if (!resp.ok) {
        const j = await resp.json().catch(() => ({}));
        showToast(j.detail || 'Gagal mengunggah dokumen.', 'error');
        return;
      }
      showToast('Dokumen diunggah & diindeks ke database.', 'success');
      $('#uploadForm').reset();
      $('#adminFileName').classList.add('hidden');
      loadDocuments();
    } catch (e) {
      showToast('Gagal: ' + e.message, 'error');
    }
  }

  async function loadDocuments() {
    if (!API_BASE || !state.adminSession) return;
    $('#docTableBody').innerHTML = '';
    $('#docEmpty').classList.add('hidden');
    $('#docLoading').classList.remove('hidden');
    try {
      const resp = await fetch(API_BASE + '/api/admin/documents', {
        headers: await adminHeader(),
      });
      if (!resp.ok) {
        $('#docLoading').classList.add('hidden');
        showToast('Gagal memuat dokumen.', 'error');
        return;
      }
      const data = await resp.json();
      $('#docLoading').classList.add('hidden');
      const docs = data.documents || data || [];
      const body = $('#docTableBody');
      if (!docs.length) {
        $('#docEmpty').classList.remove('hidden');
        return;
      }
      docs.forEach((d) => {
        const tr = el('tr', { class: 'hover:bg-slate-50' });
        const titleTd = el('td', { class: 'px-4 py-3 text-sm font-medium text-slate-900' }, [el('span', { text: d.title })]);
        tr.appendChild(titleTd);
        tr.appendChild(el('td', { class: 'px-4 py-3 text-sm text-slate-600 hidden md:table-cell' }, [el('span', { text: d.author || '-' })]));
        tr.appendChild(el('td', { class: 'px-4 py-3 text-sm text-slate-600 hidden lg:table-cell' }, [el('span', { text: d.year || '-' })]));
        const status = d.is_public
          ? el('span', { class: 'inline-flex px-2 py-0.5 text-xs font-medium bg-success-50 text-success-600 rounded-full', text: 'Publik' })
          : el('span', { class: 'inline-flex px-2 py-0.5 text-xs font-medium bg-slate-100 text-slate-600 rounded-full', text: 'Privat' });
        tr.appendChild(el('td', { class: 'px-4 py-3' }, [status]));
        const del = el('button', {
          class: 'px-2 py-1 text-sm text-danger-600 border border-danger-200 rounded hover:bg-danger-50 transition-colors',
          text: 'Hapus',
          onclick: () => deleteDocument(d.id),
        });
        tr.appendChild(el('td', { class: 'px-4 py-3' }, [del]));
        body.appendChild(tr);
      });
    } catch (e) {
      $('#docLoading').classList.add('hidden');
      showToast('Gagal memuat: ' + e.message, 'error');
    }
  }

  async function deleteDocument(id) {
    if (!confirm('Hapus dokumen ini dari repositori?')) return;
    try {
      const resp = await fetch(API_BASE + '/api/admin/documents/' + id, {
        method: 'DELETE',
        headers: await adminHeader(),
      });
      if (!resp.ok) { showToast('Gagal menghapus.', 'error'); return; }
      showToast('Dokumen dihapus.', 'success');
      loadDocuments();
    } catch (e) {
      showToast('Gagal: ' + e.message, 'error');
    }
  }

  // ---------- Result tab buttons ----------
  function initResultTabs() {
    const tabs = $$('.result-tab-btn');
    tabs.forEach((t) => {
      t.addEventListener('click', () => {
        const target = t.dataset.resultTab;
        tabs.forEach((b) => {
          b.classList.remove('active', 'text-primary-600', 'border-b-2', 'border-primary-600');
          b.classList.add('text-slate-500');
        });
        t.classList.add('active', 'text-primary-600', 'border-b-2', 'border-primary-600');
        t.classList.remove('text-slate-500');
        $$('.result-tab-panel').forEach((p) => p.classList.add('hidden'));
        $('#result' + target.charAt(0).toUpperCase() + target.slice(1)).classList.remove('hidden');
      });
    });
    $('#btnNewCheck').addEventListener('click', () => {
      $('#resultsSection').classList.add('hidden');
      $('#panelCheck').classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    $('#btnDownloadReport').addEventListener('click', downloadReport);
  }

  // ---------- Wire up ----------
  function init() {
    initTabs();
    initTextInput();
    initFileUpload();
    initExample();
    initAdmin();
    initResultTabs();
    $('#btnCheck').addEventListener('click', runCheck);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
