// "Моят час" — the teacher's single working screen (shkolo-inspired, adapted):
// pick a date -> pick one of your scheduled slots -> set topic + homework ->
// enter a percentage result and/or a praise/remark sticker per student ->
// save everything at once. No attendance (by design).
import { supabase } from '../lib/supabaseClient.js';

const msgEl = document.getElementById('msg');
const teacherNameEl = document.getElementById('teacher-name');
const dateInput = document.getElementById('lesson-date');
const slotSelect = document.getElementById('slot-select');
const slotHintEl = document.getElementById('slot-hint');
const lessonSection = document.getElementById('lesson-section');
const emptyState = document.getElementById('empty-state');
const topicInput = document.getElementById('lesson-topic');
const topic2Input = document.getElementById('lesson-topic2');
const hoursEl = document.getElementById('mh-hours');
const homeworkTitleInput = document.getElementById('homework-title');

const COURSE_HOURS = 120; // 60 сесии × 2 учебни часа
const homeworkDueInput = document.getElementById('homework-due');
const bulkTypeSelect = document.getElementById('bulk-type');
const bulkPercentInput = document.getElementById('bulk-percent');
const bulkApplyBtn = document.getElementById('bulk-apply');
const studentsListEl = document.getElementById('students-list');
const saveAllBtn = document.getElementById('save-all-btn');

const GRADE_TYPES = ['Писане', 'Тест', 'Диктовка', 'Говорене', 'Граматика', 'Четене', 'Слушане'];

let currentUser = null;
let currentRole = null;
let currentLessonId = null;       // lesson row id for the picked date (for attendance)
let currentHomeworkId = null;     // homework row id for the picked session (group+date)
let slots = [];
let students = [];               // [{ student_id, full_name }]
let recentByStudent = new Map(); // student_id -> [{ percentage, title }]
let absenceCountByStudent = new Map(); // student_id -> accumulated absence count
const remarkState = new Map();   // student_id -> 'praise' | 'remark' | null
const absentState = new Map();   // student_id -> true if marked absent for this session

function showMessage(text, ok = false) {
  if (!msgEl) return;
  msgEl.textContent = text || '';
  msgEl.className = `msg small mb-3 ${ok ? 'text-success' : 'text-danger'}`;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#039;');
}

function todayIso() {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function isoWeekday(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  const wd = d.getDay();
  return wd === 0 ? 7 : wd; // 1 = Monday ... 7 = Sunday
}

function hhmm(t) { return String(t || '').slice(0, 5); }

function percentBadge(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return '';
  let band = 2;
  if (n >= 95) band = 6; else if (n >= 85) band = 5; else if (n >= 70) band = 4; else if (n >= 50) band = 3;
  return `<span class="elite-grade elite-grade-${band}">${Math.round(n)}%</span>`;
}

function typeOptions(selected) {
  return GRADE_TYPES
    .map((t) => `<option value="${escapeHtml(t)}"${t === selected ? ' selected' : ''}>${escapeHtml(t)}</option>`)
    .join('');
}

async function requireTeacher() {
  const { data: sessionData } = await supabase.auth.getSession();
  const session = sessionData.session;
  if (!session) { window.location.href = 'login.html'; return false; }
  currentUser = session.user;

  const { data: profile, error } = await supabase
    .from('profiles').select('role, full_name').eq('id', currentUser.id).single();
  if (error) { showMessage(`Грешка при профил: ${error.message}`); return false; }

  currentRole = profile.role;
  if (currentRole !== 'teacher' && currentRole !== 'admin') {
    showMessage('Тази страница е за учители.');
    return false;
  }
  teacherNameEl.textContent = profile.full_name || currentUser.email;
  return true;
}

// The teacher's scheduled slots for the weekday of the chosen date.
async function loadSlotsForDate() {
  const dateStr = dateInput.value || todayIso();
  const wd = isoWeekday(dateStr);

  // Неучебен ден (маркиран от администратора в календара) → няма часове.
  const { data: ntd } = await supabase
    .from('non_teaching_days').select('title').eq('event_date', dateStr).maybeSingle();
  if (ntd) {
    slots = [];
    slotSelect.innerHTML = '<option value="">Неучебен ден</option>';
    slotHintEl.textContent = `Неучебен ден${ntd.title ? ' — ' + ntd.title : ''}. Няма часове за този ден.`;
    lessonSection.classList.add('hidden');
    emptyState.classList.remove('hidden');
    document.getElementById('mh-savebar')?.classList.add('hidden');
    return;
  }

  // Teacher sees only their own groups' slots (groups fetched first — avoids the
  // embedded-filter that returned empty); admin sees all groups' slots.
  let groupIds = null;
  if (currentRole === 'teacher') {
    const { data: myGroups } = await supabase.from('groups').select('id').eq('teacher_id', currentUser.id);
    groupIds = (myGroups || []).map((g) => g.id);
  }

  if (groupIds && groupIds.length === 0) {
    slots = [];
  } else {
    let q = supabase
      .from('schedule_slots')
      .select('id, group_id, day_of_week, start_time, end_time, room, groups(name)')
      .eq('day_of_week', wd)
      .order('start_time');
    if (groupIds) q = q.in('group_id', groupIds);

    const { data, error } = await q;
    if (error) {
      showMessage(`Грешка при разписанието: ${error.message}`);
      slots = [];
    } else {
      slots = data || [];
    }
  }

  if (slots.length === 0) {
    slotSelect.innerHTML = '<option value="">Няма часове за този ден</option>';
    slotHintEl.textContent = 'В този ден нямаш часове по разписание. Разписанието се прави от администратора.';
    lessonSection.classList.add('hidden');
    emptyState.classList.remove('hidden');
    document.getElementById('mh-savebar')?.classList.add('hidden');
    return;
  }

  slotHintEl.textContent = 'Часовете идват от седмичното разписание, направено от администратора.';
  slotSelect.innerHTML = '<option value="">Избери час…</option>' + slots
    .map((s, i) => `<option value="${i}">Час ${i + 1} / ${hhmm(s.start_time)}–${hhmm(s.end_time)} — ${escapeHtml(s.groups?.name || '')}${s.room ? ` (зала ${escapeHtml(s.room)})` : ''}</option>`)
    .join('');
}

async function loadLessonScreen() {
  const idx = slotSelect.value;
  if (idx === '') {
    lessonSection.classList.add('hidden');
    emptyState.classList.remove('hidden');
    document.getElementById('mh-savebar')?.classList.add('hidden');
    return;
  }

  const slot = slots[Number(idx)];
  if (!slot) return;

  const groupId = slot.group_id;
  const dateStr = dateInput.value || todayIso();

  showMessage('Зареждаме...');
  remarkState.clear();
  absentState.clear();

  const { data: lesson } = await supabase
    .from('lessons').select('id, topic, topic2').eq('group_id', groupId).eq('lesson_date', dateStr).maybeSingle();
  topicInput.value = lesson?.topic || '';
  if (topic2Input) topic2Input.value = lesson?.topic2 || '';
  currentLessonId = lesson?.id || null;

  await loadHours(groupId);

  // Домашно за ТАЗИ сесия (по група + дата) — показва се обратно и се редактира.
  currentHomeworkId = null;
  const { data: hw } = await supabase
    .from('homeworks').select('id, title, due_date')
    .eq('group_id', groupId).eq('lesson_date', dateStr)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  homeworkTitleInput.value = hw?.title || '';
  if (homeworkDueInput) homeworkDueInput.value = hw?.due_date || '';
  currentHomeworkId = hw?.id || null;

  const { data: enrolled, error: enrErr } = await supabase
    .from('group_students').select('student_id').eq('group_id', groupId);
  if (enrErr) { showMessage(`Грешка при учениците: ${enrErr.message}`); return; }

  const ids = [...new Set((enrolled || []).map((r) => r.student_id).filter(Boolean))];
  students = [];
  if (ids.length) {
    const { data: profs } = await supabase.from('profiles').select('id, full_name').in('id', ids);
    const nameById = new Map((profs || []).map((p) => [p.id, p.full_name]));
    students = ids
      .map((id) => ({ student_id: id, full_name: nameById.get(id) || `#${String(id).slice(0, 8)}` }))
      .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name), 'bg'));
  }

  recentByStudent = new Map();
  const { data: grades } = await supabase
    .from('grades').select('id, student_id, percentage, title, graded_on')
    .eq('group_id', groupId).order('graded_on', { ascending: false }).limit(200);
  (grades || []).forEach((g) => {
    const list = recentByStudent.get(g.student_id) || [];
    if (list.length < 4) list.push(g);
    recentByStudent.set(g.student_id, list);
  });

  // Accumulated absences per student (running statistic). Two-step: group's
  // lesson ids, then attendance filtered by those ids — the embedded-filter
  // (`lessons!inner` + `.eq('lessons.group_id', …)`) returns empty here.
  absenceCountByStudent = new Map();
  const { data: groupLessons } = await supabase.from('lessons').select('id').eq('group_id', groupId);
  const groupLessonIds = (groupLessons || []).map((l) => l.id);
  if (groupLessonIds.length) {
    const { data: absences } = await supabase
      .from('attendance').select('student_id').in('lesson_id', groupLessonIds).eq('status', 'absent');
    (absences || []).forEach((a) => {
      absenceCountByStudent.set(a.student_id, (absenceCountByStudent.get(a.student_id) || 0) + 1);
    });
  }

  // Отсъствия, вече записани за ТОЗИ час — за да се покажат чекнати при повторно отваряне.
  if (currentLessonId) {
    const { data: todayAbs } = await supabase
      .from('attendance').select('student_id').eq('lesson_id', currentLessonId).eq('status', 'absent');
    (todayAbs || []).forEach((a) => absentState.set(a.student_id, true));
  }

  renderStudents();
  lessonSection.classList.remove('hidden');
  emptyState.classList.add('hidden');
  showMessage('');
}

// Взети учебни часове за групата: всяка попълнена тема = 1 час (45 мин).
// Всяка сесия има 2 теми (2 часа); целият курс = 120 часа.
async function loadHours(groupId) {
  if (!hoursEl) return;
  const { data, error } = await supabase
    .from('lessons').select('topic, topic2').eq('group_id', groupId);
  if (error) { hoursEl.classList.add('hidden'); return; }
  const filled = (v) => String(v ?? '').trim() !== '' && String(v).trim() !== 'Час';
  let taken = 0;
  (data || []).forEach((l) => { if (filled(l.topic)) taken += 1; if (filled(l.topic2)) taken += 1; });
  const pct = Math.min(100, Math.round((taken / COURSE_HOURS) * 100));
  hoursEl.innerHTML = `
    <div class="mh-hours-top">
      <span><i class="bi bi-mortarboard me-1"></i>Взети учебни часове</span>
      <strong>${taken} / ${COURSE_HOURS}</strong>
    </div>
    <div class="mh-hours-bar"><span style="width:${pct}%"></span></div>
    <div class="mh-hours-note">Остават ${Math.max(0, COURSE_HOURS - taken)} часа · всяка сесия = 2 часа (по 45 мин)</div>`;
  hoursEl.classList.remove('hidden');
}

function studentInitials(name) {
  const p = String(name || '').trim().split(/\s+/).filter(Boolean);
  return ((p[0]?.[0] || '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase() || '•';
}

function renderStudents() {
  if (students.length === 0) {
    studentsListEl.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3"><i class="bi bi-inbox me-1"></i>В тази група още няма записани ученици.</td></tr>';
    document.getElementById('mh-savebar')?.classList.remove('hidden');
    updateProgress();
    return;
  }

  studentsListEl.innerHTML = students.map((s, i) => {
    const recent = (recentByStudent.get(s.student_id) || [])
      .map((g) => `<button type="button" class="mh-grade-edit js-edit-grade" data-id="${escapeHtml(g.id)}" data-pct="${escapeHtml(g.percentage)}" data-type="${escapeHtml(g.title || '')}" data-date="${escapeHtml(g.graded_on || '')}" data-name="${escapeHtml(s.full_name)}" title="${escapeHtml((g.title || '') + ' · ' + (g.graded_on || '') + ' · натисни за редакция')}">${percentBadge(g.percentage)}<i class="bi bi-pencil-fill mh-grade-pen"></i></button>`).join('');
    const sid = escapeHtml(s.student_id);
    const absCount = absenceCountByStudent.get(s.student_id) || 0;
    const isAbsent = absentState.get(s.student_id) === true;
    return `
      <tr class="mh-row${isAbsent ? ' is-absent' : ''}" data-sid="${sid}">
        <td class="mh-cell-name">
          <span class="mh-num">${i + 1}</span>
          <span class="mh-avatar-sm">${escapeHtml(studentInitials(s.full_name))}</span>
          <span>${escapeHtml(s.full_name)}</span>
        </td>
        <td>
          <button class="mh-att js-absent${isAbsent ? ' is-absent' : ''}" data-id="${sid}" type="button" title="${absCount ? `${absCount} отсъствия общо` : 'Присъства'}">
            <i class="bi ${isAbsent ? 'bi-calendar-x' : 'bi-check-circle'} js-abs-icon"></i><span class="js-abs-label">${isAbsent ? 'Отсъства' : 'Присъства'}</span>
          </button>
        </td>
        <td><div class="mh-recent-sm">${recent || '<span class="elite-muted small">—</span>'}</div></td>
        <td><input class="form-control form-control-sm js-pct mh-pct" data-id="${sid}" type="number" min="0" max="100" inputmode="numeric" placeholder="—" /></td>
        <td><select class="form-select form-select-sm js-type mh-type" data-id="${sid}">${typeOptions(bulkTypeSelect?.value || 'Тест')}</select></td>
        <td>
          <div class="mh-fb">
            <button class="mh-fb-btn js-praise" data-id="${sid}" type="button" title="Похвала"><i class="bi bi-emoji-smile"></i></button>
            <button class="mh-fb-btn js-remark" data-id="${sid}" type="button" title="Забележка"><i class="bi bi-exclamation-triangle"></i></button>
          </div>
        </td>
      </tr>
      <tr class="mh-note-row js-note-wrap hidden" data-id="${sid}">
        <td colspan="6"><input class="form-control form-control-sm js-note" data-id="${sid}" placeholder="Текст на отзива…" /></td>
      </tr>`;
  }).join('');

  studentsListEl.querySelectorAll('.js-praise').forEach((b) => b.addEventListener('click', () => toggleRemark(b.dataset.id, 'praise')));
  studentsListEl.querySelectorAll('.js-remark').forEach((b) => b.addEventListener('click', () => toggleRemark(b.dataset.id, 'remark')));
  studentsListEl.querySelectorAll('.js-absent').forEach((b) => b.addEventListener('click', () => toggleAbsent(b.dataset.id)));
  studentsListEl.querySelectorAll('.js-pct').forEach((el) => el.addEventListener('input', () => { colorPct(el); updateProgress(); }));
  studentsListEl.querySelectorAll('.js-edit-grade').forEach((b) => b.addEventListener('click', () => openGradeEditor(b.dataset)));

  document.getElementById('mh-savebar')?.classList.remove('hidden');
  updateProgress();
}

// --- Редакция на вече въведена оценка (при грешка) ------------------------
let gradeModal = null;
let editingGradeId = null;
function ensureGradeModal() {
  if (gradeModal) return gradeModal;
  const wrap = document.createElement('div');
  wrap.className = 'mh-modal-backdrop hidden';
  wrap.innerHTML = `
    <div class="mh-modal" role="dialog" aria-modal="true" aria-label="Редакция на оценка">
      <h3 class="mh-modal-title"><i class="bi bi-pencil-square me-1"></i>Редакция на оценка</h3>
      <div class="mh-modal-sub" id="gm-sub"></div>
      <label class="form-label fw-semibold mt-2 mb-1" for="gm-pct">Резултат %</label>
      <input id="gm-pct" class="form-control" type="number" min="0" max="100" inputmode="numeric" />
      <label class="form-label fw-semibold mt-2 mb-1" for="gm-type">Тип</label>
      <select id="gm-type" class="form-select"></select>
      <p class="msg small mt-2 mb-0" id="gm-msg"></p>
      <div class="mh-modal-actions">
        <button class="btn btn-outline-danger btn-sm" id="gm-delete" type="button"><i class="bi bi-trash me-1"></i>Изтрий</button>
        <span class="flex-grow-1"></span>
        <button class="btn btn-outline-secondary btn-sm" id="gm-cancel" type="button">Отказ</button>
        <button class="btn btn-primary btn-sm" id="gm-save" type="button"><i class="bi bi-check2 me-1"></i>Запази</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  wrap.querySelector('#gm-type').innerHTML = typeOptions('Тест');
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeGradeModal(); });
  wrap.querySelector('#gm-cancel').addEventListener('click', closeGradeModal);
  wrap.querySelector('#gm-save').addEventListener('click', saveGradeEdit);
  wrap.querySelector('#gm-delete').addEventListener('click', deleteGradeEdit);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wrap.classList.contains('hidden')) closeGradeModal(); });
  gradeModal = wrap;
  return wrap;
}
function openGradeEditor(ds) {
  const m = ensureGradeModal();
  editingGradeId = ds.id;
  m.querySelector('#gm-sub').textContent = [ds.name, ds.type, ds.date].filter(Boolean).join(' · ');
  m.querySelector('#gm-pct').value = ds.pct;
  m.querySelector('#gm-type').value = ds.type || 'Тест';
  const msg = m.querySelector('#gm-msg'); msg.textContent = ''; msg.className = 'msg small mt-2 mb-0';
  m.classList.remove('hidden');
  m.querySelector('#gm-pct').focus();
}
function closeGradeModal() { gradeModal?.classList.add('hidden'); editingGradeId = null; }
function gmError(text) { const msg = gradeModal.querySelector('#gm-msg'); msg.textContent = text; msg.className = 'msg small mt-2 mb-0 text-danger'; }
async function saveGradeEdit() {
  if (!editingGradeId) return;
  const pct = Number(gradeModal.querySelector('#gm-pct').value);
  const type = gradeModal.querySelector('#gm-type').value;
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) { gmError('Въведи процент между 0 и 100.'); return; }
  const btn = gradeModal.querySelector('#gm-save'); btn.disabled = true;
  const { error } = await supabase.from('grades').update({ percentage: pct, title: type }).eq('id', editingGradeId);
  btn.disabled = false;
  if (error) { gmError(`Грешка: ${error.message}`); return; }
  closeGradeModal();
  showMessage('Оценката е редактирана ✓', true);
  await loadLessonScreen();
}
async function deleteGradeEdit() {
  if (!editingGradeId) return;
  const btn = gradeModal.querySelector('#gm-delete'); btn.disabled = true;
  const { error } = await supabase.from('grades').delete().eq('id', editingGradeId);
  btn.disabled = false;
  if (error) { gmError(`Грешка: ${error.message}`); return; }
  closeGradeModal();
  showMessage('Оценката е изтрита ✓', true);
  await loadLessonScreen();
}

// Colour the % input by band as the teacher types, and mark the card as graded.
function colorPct(el) {
  el.classList.remove('pct-good', 'pct-mid', 'pct-low');
  const v = el.value === '' ? null : Number(el.value);
  const card = el.closest('.mh-row');
  card?.classList.toggle('is-graded', v !== null && Number.isFinite(v));
  if (v === null || !Number.isFinite(v)) return;
  if (v >= 85) el.classList.add('pct-good');
  else if (v >= 60) el.classList.add('pct-mid');
  else el.classList.add('pct-low');
}

// "Оценени X / Y" progress chip.
function updateProgress() {
  const prog = document.getElementById('mh-progress');
  if (!prog) return;
  const total = students.length;
  let graded = 0;
  studentsListEl.querySelectorAll('.js-pct').forEach((el) => { if (el.value !== '') graded += 1; });
  prog.textContent = `Оценени ${graded} / ${total}`;
  prog.classList.toggle('done', total > 0 && graded === total);
}

function toggleAbsent(sid) {
  const next = !absentState.get(sid);
  absentState.set(sid, next);
  const btn = studentsListEl.querySelector(`.js-absent[data-id="${CSS.escape(sid)}"]`);
  btn?.classList.toggle('is-absent', next);
  studentsListEl.querySelector(`.mh-row[data-sid="${CSS.escape(sid)}"]`)?.classList.toggle('is-absent', next);
  const label = btn?.querySelector('.js-abs-label');
  const icon = btn?.querySelector('.js-abs-icon');
  if (label) label.textContent = next ? 'Отсъства' : 'Присъства';
  if (icon) icon.className = `js-abs-icon bi ${next ? 'bi-calendar-x' : 'bi-check-circle'}`;
}

function toggleRemark(sid, kind) {
  const next = remarkState.get(sid) === kind ? null : kind;
  remarkState.set(sid, next);
  const q = (cls) => studentsListEl.querySelector(`${cls}[data-id="${CSS.escape(sid)}"]`);
  q('.js-praise')?.classList.toggle('is-active', next === 'praise');
  q('.js-remark')?.classList.toggle('is-active', next === 'remark');
  q('.js-note-wrap')?.classList.toggle('hidden', !next);
}

// Горният тип = тип за целия час: при смяна се прилага на всички ученици веднага.
function applyTypeToAll() {
  const type = bulkTypeSelect.value;
  studentsListEl.querySelectorAll('.js-type').forEach((el) => { el.value = type; });
}
bulkTypeSelect?.addEventListener('change', () => {
  applyTypeToAll();
  showMessage(`Тип „${bulkTypeSelect.value}“ е приложен на всички ученици.`, true);
});

bulkApplyBtn?.addEventListener('click', () => {
  const pct = bulkPercentInput.value;
  // Типът се прилага винаги; процентът — само ако е въведен.
  applyTypeToAll();
  if (pct !== '') {
    studentsListEl.querySelectorAll('.js-pct').forEach((el) => { el.value = pct; colorPct(el); });
    updateProgress();
    showMessage('Тип и резултат са приложени на всички. Не забравяй „Запази промените“.', true);
  } else {
    showMessage('Типът е приложен на всички. Въведи резултатите по ученик и запази.', true);
  }
});

saveAllBtn?.addEventListener('click', async () => {
  const idx = slotSelect.value;
  if (idx === '') { showMessage('Избери час.'); return; }
  const slot = slots[Number(idx)];
  const groupId = slot.group_id;
  const dateStr = dateInput.value || todayIso();

  saveAllBtn.disabled = true;
  showMessage('Записваме...');

  try {
    // 1) Lesson — one per group per date, holding both academic hours' topics;
    //    also needed to attach absences.
    const topic = topicInput.value.trim();
    const topic2 = (topic2Input?.value || '').trim();
    const anyAbsent = [...absentState.values()].some(Boolean);
    let lessonId = null;
    if (topic || topic2 || anyAbsent) {
      const { data: existing } = await supabase
        .from('lessons').select('id').eq('group_id', groupId).eq('lesson_date', dateStr).maybeSingle();
      if (existing?.id) {
        lessonId = existing.id;
        if (topic || topic2) {
          const { error } = await supabase.from('lessons').update({ topic, topic2 }).eq('id', lessonId);
          if (error) throw new Error(`тема: ${error.message}`);
        }
      } else {
        const { data: created, error } = await supabase.from('lessons')
          .insert({ group_id: groupId, lesson_date: dateStr, topic: topic || 'Час', topic2: topic2 || null, created_by: currentUser.id })
          .select('id').single();
        if (error) throw new Error(`тема: ${error.message}`);
        lessonId = created.id;
      }
    }

    // 2) Homework for this session (one per group+date). Update the existing
    //    row, insert a new one, or delete it if the field was cleared.
    const hwTitle = homeworkTitleInput.value.trim();
    const hwDue = homeworkDueInput.value || null;
    if (hwTitle) {
      if (currentHomeworkId) {
        const { error } = await supabase.from('homeworks')
          .update({ title: hwTitle, due_date: hwDue }).eq('id', currentHomeworkId);
        if (error) throw new Error(`домашно: ${error.message}`);
      } else {
        const { data: created, error } = await supabase.from('homeworks').insert({
          group_id: groupId, title: hwTitle, due_date: hwDue,
          lesson_date: dateStr, created_by: currentUser.id,
        }).select('id').single();
        if (error) throw new Error(`домашно: ${error.message}`);
        currentHomeworkId = created.id;
      }
    } else if (currentHomeworkId) {
      const { error } = await supabase.from('homeworks').delete().eq('id', currentHomeworkId);
      if (error) throw new Error(`домашно: ${error.message}`);
      currentHomeworkId = null;
    }

    // 3) Results (percentage + type)
    const gradeRows = [];
    studentsListEl.querySelectorAll('.js-pct').forEach((el) => {
      if (el.value === '') return;
      const n = Number(el.value);
      if (!Number.isFinite(n) || n < 0 || n > 100) return;
      const sid = el.dataset.id;
      const type = studentsListEl.querySelector(`.js-type[data-id="${CSS.escape(sid)}"]`)?.value || 'Тест';
      gradeRows.push({
        group_id: groupId, student_id: sid, percentage: n, title: type,
        graded_on: dateStr, created_by: currentUser.id,
      });
    });
    if (gradeRows.length) {
      const { error } = await supabase.from('grades').insert(gradeRows);
      if (error) throw new Error(`резултати: ${error.message}`);
    }

    // 4) Praise / remarks
    const remarkRows = [];
    remarkState.forEach((kind, sid) => {
      if (!kind) return;
      const note = studentsListEl.querySelector(`.js-note[data-id="${CSS.escape(sid)}"]`)?.value.trim();
      remarkRows.push({
        group_id: groupId, student_id: sid, type: kind,
        note: note || (kind === 'praise' ? 'Похвала' : 'Забележка'),
        created_by: currentUser.id,
      });
    });
    if (remarkRows.length) {
      const { error } = await supabase.from('remarks').insert(remarkRows);
      if (error) throw new Error(`отзиви: ${error.message}`);
    }

    // 5) Attendance — reconcile this lesson's absences so they accumulate as a
    //    statistic. Clear the lesson's rows and insert the currently-marked
    //    absents, so un-marking also persists. Needs a lesson row: use the one
    //    just created, else the pre-seeded one loaded for this date.
    let absentCount = 0;
    const effLessonId = lessonId || currentLessonId;
    if (effLessonId) {
      const { error: delErr } = await supabase.from('attendance').delete().eq('lesson_id', effLessonId);
      if (delErr) throw new Error(`отсъствия: ${delErr.message}`);
      const absentIds = [...absentState.entries()].filter(([, v]) => v).map(([sid]) => sid);
      if (absentIds.length) {
        const rows = absentIds.map((sid) => ({ lesson_id: effLessonId, student_id: sid, status: 'absent' }));
        const { error } = await supabase.from('attendance').insert(rows);
        if (error) throw new Error(`отсъствия: ${error.message}`);
      }
      absentCount = absentIds.length;
    }

    showMessage(`Записано ✓ — ${gradeRows.length} резултата, ${remarkRows.length} отзива, ${absentCount} отсъствия.`, true);
    await loadLessonScreen();
  } catch (e) {
    showMessage(`Грешка при запис: ${e.message}`);
  } finally {
    saveAllBtn.disabled = false;
  }
});

dateInput?.addEventListener('change', async () => {
  await loadSlotsForDate();
  await loadLessonScreen();
});
slotSelect?.addEventListener('change', loadLessonScreen);

(async function init() {
  const ok = await requireTeacher();
  if (!ok) return;
  dateInput.value = todayIso();
  bulkTypeSelect.innerHTML = typeOptions('Тест');
  await loadSlotsForDate();
})();
