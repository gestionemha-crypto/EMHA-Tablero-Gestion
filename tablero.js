import { firebaseConfig, loginAliases, loginDomain } from './firebase-config.js';
import { statuses, areas, priorities, readBackup, ganttRows } from './board-data.js';

const $ = id => document.getElementById(id);
const login = $('login');
const submit = login.querySelector('button[type="submit"]');
const create = $('create');
const logout = $('logout');
const status = (message, error = false) => {
  $('status').dataset.error = String(error);
  $('status').textContent = message;
};
const node = (tag, text) => {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
};
function label(text, control) {
  const wrapper = node('label', text);
  wrapper.append(control);
  return wrapper;
}

async function start() {
  if (!['apiKey', 'authDomain', 'projectId', 'appId'].every(key => firebaseConfig[key])) {
    status('El acceso en línea todavía requiere configuración de Firebase.', true);
    return;
  }
  status('Conectando…');
  const sdk = 'https://www.gstatic.com/firebasejs/11.10.0';
  const [{ initializeApp }, { getAuth, setPersistence, browserSessionPersistence, signInWithEmailAndPassword, onAuthStateChanged, signOut },
    { getFirestore, collection, doc, onSnapshot, query, where, addDoc, updateDoc, getDoc, runTransaction, serverTimestamp }] =
    await Promise.all([import(sdk + '/firebase-app.js'), import(sdk + '/firebase-auth.js'), import(sdk + '/firebase-firestore.js')]);
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  await setPersistence(auth, browserSessionPersistence);

  let session = 0;
  let subscriptions = [];
  let people = new Map();
  let activities = new Map();
  let projects = new Set();
  let administrator = false;
  let view = 'board';
  let backup = null;
  const projectFilter = $('project-filter');
  const areaFilter = $('area-filter');
  const priorityFilter = $('priority-filter');
  const boardReport = $('board-report');
  const adminTools = $('admin-tools');
  const importButton = $('import-backup');
  const backupFile = $('backup-file');
  const backupPreview = $('backup-preview');
  const projectForm = $('new-project');
  const projectKey = name => Array.from(new TextEncoder().encode(name), byte => byte.toString(16).padStart(2, '0')).join('');
  const meta = () => ({ updatedAt: serverTimestamp(), updatedBy: auth.currentUser.uid });
  const metrics = tasks => [
    ['Total de tareas', tasks.length],
    ['Tareas abiertas', tasks.filter(task => task.status !== 'finalizado').length],
    ['Tareas en ejecución', tasks.filter(task => task.status === 'en_curso').length],
    ['Críticas abiertas', tasks.filter(task => task.priority === 'critica' && task.status !== 'finalizado').length]
  ];
  function options(select, entries, placeholder) {
    const selected = select.value;
    select.replaceChildren(new Option(placeholder, ''), ...entries.map(([value, text]) => new Option(text, value)));
    select.value = entries.some(([value]) => value === selected) ? selected : '';
  }
  options(areaFilter, Object.entries(areas), 'Todas');
  options(priorityFilter, Object.entries(priorities), 'Todas');
  options(create.elements.area, Object.entries(areas), 'Sin área');
  options(create.elements.priority, Object.entries(priorities), 'Media');
  for (const field of [$('search-tasks'), projectFilter, areaFilter, priorityFilter]) field.addEventListener('input', () => render(administrator));
  for (const button of document.querySelectorAll('[data-view]')) {
    button.onclick = () => {
      view = button.dataset.view;
      for (const other of document.querySelectorAll('[data-view]')) other.setAttribute('aria-pressed', String(other === button));
      render(administrator);
    };
  }

  function renderReport(tasks) {
    const section = node('section', '');
    section.className = 'panel';
    if (view === 'summary') {
      section.append(node('h3', 'Resumen por proyecto'));
      const names = new Set(tasks.map(task => task.project || 'Sin proyecto'));
      for (const name of names) {
        const group = tasks.filter(task => (task.project || 'Sin proyecto') === name);
        const progress = Math.round(group.reduce((sum, task) => sum + task.progress, 0) / group.length);
        section.append(node('p', name + ' · ' + group.length + ' tareas · ' + progress + ' % de avance promedio'));
      }
      if (!names.size) section.append(node('p', 'No hay tareas para mostrar.'));
    } else {
      section.append(node('h3', 'Cronograma de tareas con fecha'));
      const rows = ganttRows(tasks);
      const first = rows[0]?.start;
      const last = Math.max(...rows.map(row => row.end));
      const day = 86400000;
      const span = last - first + day;
      const date = time => new Date(time).toLocaleDateString('es-BO', { timeZone: 'UTC' });
      for (const row of rows) {
        const item = node('div', '');
        item.className = 'timeline-row';
        item.append(node('span', row.task.title + ' · ' + date(row.start) + ' a ' + date(row.end)));
        const track = node('div', '');
        track.className = 'timeline-track';
        const bar = node('div', '');
        bar.className = 'timeline-bar';
        bar.style.marginLeft = (100 * (row.start - first) / span) + '%';
        bar.style.width = (100 * (row.end - row.start + day) / span) + '%';
        track.append(bar);
        item.append(track);
        section.append(item);
      }
      if (!rows.length) section.append(node('p', 'No hay tareas con fecha de vencimiento.'));
    }
    boardReport.replaceChildren(section);
  }

  login.addEventListener('submit', async event => {
    event.preventDefault();
    const identifier = login.elements.username.value.trim().toLowerCase();
    const match = /^([a-z0-9][a-z0-9._-]{0,63})(?:@([a-z0-9.-]+))?$/.exec(identifier);
    const username = match?.[1];
    const email = username && (Object.hasOwn(loginAliases, username) ? loginAliases[username] : username + '@' + loginDomain);
    if (!email || (match[2] && identifier !== email)) {
      status('Ingresa tu usuario o el correo registrado en EMHA.', true);
      return;
    }
    submit.disabled = true;
    try {
      await signInWithEmailAndPassword(auth, email, login.elements.password.value);
    } catch (error) {
      status(error.code === 'auth/too-many-requests' ? 'Demasiados intentos. Intenta más tarde.' :
        error.code === 'auth/network-request-failed' ? 'No se pudo conectar. Verifica tu conexión.' :
        'Usuario o contraseña incorrectos.', true);
    } finally {
      login.elements.password.value = '';
      submit.disabled = false;
    }
  });

  logout.onclick = async () => {
    try { await signOut(auth); } catch { status('No se pudo cerrar la sesión. Intenta nuevamente.', true); }
  };

  function render(admin) {
    const list = $('tasks');
    const current = new Set(activities.keys());
    const names = [...new Set([...projects, ...[...activities.values()].map(task => task.project).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'es'));
    options(projectFilter, names.map(name => [name, name]), 'Todos los proyectos');
    options(create.elements.project, names.map(name => [name, name]), 'Sin proyecto');
    const term = $('search-tasks').value.trim().toLocaleLowerCase('es');
    const sorted = [...activities].filter(([, task]) =>
      (!projectFilter.value || task.project === projectFilter.value)
      && (!areaFilter.value || task.area === areaFilter.value)
      && (!priorityFilter.value || task.priority === priorityFilter.value)
      && [task.title, task.description, task.project].some(text => text?.toLocaleLowerCase('es').includes(term))
    ).sort(([, a], [, b]) => a.title.localeCompare(b.title, 'es'));
    const filteredTasks = sorted.map(([, task]) => task);
    $('metrics').replaceChildren(...metrics(filteredTasks).map(([label, number]) => {
      const item = node('div', '');
      item.append(node('strong', String(number)), node('span', label));
      return item;
    }));
    if (!list.childElementCount) {
      for (const [key, name] of Object.entries(statuses)) {
        const lane = node('section', '');
        lane.dataset.phase = key;
        lane.append(node('h3', name));
        list.append(lane);
      }
    }
    list.hidden = view !== 'board';
    boardReport.hidden = view === 'board';
    if (view !== 'board') renderReport(filteredTasks);
    for (const card of list.querySelectorAll('article')) {
      if (!current.has(card.dataset.id)) card.remove();
      else card.hidden = true;
    }
    for (const [id, task] of sorted) {
      let card = [...list.querySelectorAll('article')].find(item => item.dataset.id === id);
      if (!card) {
        card = document.createElement('article');
        card.dataset.id = id;
        const title = node('h3', task.title);
        const owner = node('p', '');
        const details = node('p', '');
        const description = node('p', '');
        card.append(title, details, description);
        const form = document.createElement('form');
        const progress = document.createElement('input');
        Object.assign(progress, { type: 'number', min: '0', max: '100', step: '1', required: true });
        const phase = document.createElement('select');
        for (const [value, name] of Object.entries(statuses)) phase.add(new Option(name, value));
        const note = document.createElement('textarea');
        note.maxLength = 2000;
        const save = node('button', 'Guardar avance');
        const feedback = document.createElement('p');
        feedback.setAttribute('role', 'status');
        let dirty = false;
        let latest;
        form.addEventListener('input', () => { dirty = true; });
        form.append(label('Avance (%)', progress), label('Estado', phase), label('Nota de seguimiento', note), save, feedback);
        const assignment = document.createElement('select');
        if (admin) {
          assignment.addEventListener('change', async () => {
            assignment.disabled = true;
            try {
              await updateDoc(doc(db, 'activities', id), { assigneeUid: assignment.value, updatedAt: serverTimestamp(), updatedBy: auth.currentUser.uid });
              feedback.textContent = 'Responsable actualizado.';
            } catch {
              assignment.value = latest.assigneeUid;
              feedback.textContent = 'No se pudo cambiar el responsable.';
            } finally { assignment.disabled = false; }
          });
          card.append(label('Responsable', assignment), form);
        } else card.append(owner, form);
        form.onsubmit = async event => {
          event.preventDefault();
          save.disabled = true;
          for (const control of [progress, phase, note]) control.disabled = true;
          try {
            await updateDoc(doc(db, 'activities', id), { progress: progress.valueAsNumber, status: phase.value,
              note: note.value.trim(), updatedAt: serverTimestamp(), updatedBy: auth.currentUser.uid });
            dirty = false;
            feedback.textContent = 'Avance guardado.';
          } catch { feedback.textContent = 'No se pudo guardar el avance.'; }
          finally {
            save.disabled = false;
            for (const control of [progress, phase, note]) control.disabled = false;
          }
        };
        card.refresh = item => {
          latest = item;
          title.textContent = item.title;
          details.textContent = [item.project, areas[item.area], priorities[item.priority], item.due && 'Vence ' + item.due].filter(Boolean).join(' · ');
          details.hidden = !details.textContent;
          description.textContent = item.description ?? '';
          description.hidden = !description.textContent;
          if (admin) {
            assignment.replaceChildren(new Option(item.importedOwner ? 'Sin asignar · ' + item.importedOwner : 'Sin asignar', ''), ...[...people].map(([uid, name]) => new Option(name, uid)));
            if (item.assigneeUid && !people.has(item.assigneeUid)) assignment.add(new Option('Cuenta no disponible', item.assigneeUid));
            assignment.value = item.assigneeUid;
          } else owner.textContent = 'Actividad asignada a tu usuario';
          if (!dirty) {
            progress.value = item.progress;
            phase.value = item.status;
            note.value = item.note;
          }
        };
      }
      card.refresh(task);
      card.hidden = false;
      const lane = list.querySelector('[data-phase="' + (Object.hasOwn(statuses, task.status) ? task.status : 'pendiente') + '"]');
      if (card.parentElement !== lane) lane.append(card);
    }
    for (const lane of list.children) {
      const key = lane.dataset.phase;
      lane.firstElementChild.textContent = statuses[key] + ' · ' + lane.querySelectorAll('article:not([hidden])').length;
    }
    $('empty').hidden = view !== 'board' || sorted.length > 0;
    $('empty').textContent = activities.size ? 'Ninguna actividad coincide con estos filtros.' :
      admin ? 'Todavía no hay actividades. Puedes crearlas o importar el respaldo del tablero local.' : 'Sin actividades asignadas.';
  }

  create.onsubmit = async event => {
    event.preventDefault();
    const title = create.elements.title.value.trim();
    if (!title) return;
    const button = create.querySelector('button');
    button.disabled = true;
    try {
      await addDoc(collection(db, 'activities'), { title, assigneeUid: create.elements.assignee.value, progress: 0,
        description: create.elements.description.value.trim(), project: create.elements.project.value,
        area: create.elements.area.value, priority: create.elements.priority.value || 'media',
        due: create.elements.due.value, status: 'pendiente', note: '', ...meta() });
      create.elements.title.value = '';
      create.elements.description.value = '';
      status('Actividad creada.');
    } catch { status('No se pudo crear la actividad.', true); }
    finally { button.disabled = false; }
  };

  projectForm.onsubmit = async event => {
    event.preventDefault();
    const name = projectForm.elements.projectName.value.trim();
    if (!administrator || !name) return;
    try {
      await runTransaction(db, async transaction => {
        const ref = doc(db, 'projects', projectKey(name));
        if (!(await transaction.get(ref)).exists()) transaction.set(ref, { name });
      });
      projectForm.reset();
      status('Proyecto disponible.');
    } catch { status('No se pudo guardar el proyecto.', true); }
  };

  backupFile.onchange = async () => {
    const file = backupFile.files[0];
    backup = null;
    importButton.disabled = true;
    backupPreview.textContent = '';
    if (!file) return;
    try {
      const parsed = readBackup(JSON.parse(await file.text()));
      if (backupFile.files[0] !== file || !administrator) return;
      backup = parsed;
      backupPreview.textContent = parsed.projects.length + ' proyectos y ' + parsed.items.length + ' actividades. Revisa y asigna sus responsables después de importar.';
      importButton.disabled = !parsed.projects.length && !parsed.items.length;
    } catch (error) { backupPreview.textContent = error.message; }
  };
  importButton.onclick = async () => {
    if (!administrator || !backup) return;
    const data = backup;
    const origin = session;
    importButton.disabled = true;
    backupFile.disabled = true;
    try {
      const writes = data.projects.map(name => [doc(db, 'projects', projectKey(name)), { name }]);
      for (const {id, owner, ...task} of data.items) {
        const match = [...people].find(([, name]) => name.toLocaleLowerCase('es') === owner.toLocaleLowerCase('es'));
        writes.push([doc(db, 'activities', 'import-' + id), {...task, assigneeUid: match?.[0] ?? '', importedOwner: owner.slice(0, 120), ...meta()}]);
      }
      const added = await runTransaction(db, async transaction => {
        const snapshots = await Promise.all(writes.map(([ref]) => transaction.get(ref)));
        let count = 0;
        snapshots.forEach((snapshot, index) => {
          if (!snapshot.exists()) {
            transaction.set(...writes[index]);
            count++;
          }
        });
        return count;
      });
      if (origin !== session) return;
      backup = null;
      backupFile.value = '';
      backupPreview.textContent = added + ' registros nuevos guardados. Los registros ya importados se conservaron.';
    } catch {
      if (origin === session) {
        backupPreview.textContent = 'No se pudo importar el respaldo. No se aplicaron cambios parciales.';
        importButton.disabled = false;
      }
    } finally { backupFile.disabled = false; }
  };

  onAuthStateChanged(auth, async user => {
    const version = ++session;
    subscriptions.forEach(stop => stop());
    subscriptions = [];
    people = new Map();
    activities = new Map();
    projects = new Set();
    administrator = false;
    backup = null;
    adminTools.hidden = true;
    backupFile.value = '';
    importButton.disabled = true;
    backupPreview.textContent = '';
    $('tasks').replaceChildren();
    $('board').hidden = true;
    create.hidden = true;
    login.hidden = Boolean(user);
    logout.hidden = !user;
    submit.disabled = false;
    if (!user) { status('Ingresa con tu usuario y contraseña.'); return; }
    status('Verificando acceso…');
    try {
      const member = await getDoc(doc(db, 'members', user.uid));
      if (version !== session) return;
      const role = member.data()?.role;
      if (role !== 'admin' && role !== 'responsable') {
        status('Este usuario aún no tiene acceso al tablero. Solicita su activación.', true);
        return;
      }
      const admin = role === 'admin';
      administrator = admin;
      status('Sesión activa.');
      $('view-title').textContent = admin ? 'Actividades del equipo' : 'Mis actividades';
      $('board').hidden = false;
      create.hidden = !admin;
      adminTools.hidden = !admin;
      if (admin) subscriptions.push(onSnapshot(collection(db, 'projects'), snapshot => {
        projects = new Set(snapshot.docs.map(item => item.data().name));
        render(admin);
      }, () => status('No se pudieron cargar los proyectos.', true)));
      if (admin) subscriptions.push(onSnapshot(collection(db, 'members'), snapshot => {
        people = new Map(snapshot.docs.filter(item => ['admin','responsable'].includes(item.data().role))
          .map(item => [item.id, item.data().username]));
        create.elements.assignee.replaceChildren(...[...people].map(([id, name]) => new Option(name, id)));
        render(admin);
      }, () => status('No se pudo cargar la lista de responsables.', true)));
      const source = collection(db, 'activities');
      subscriptions.push(onSnapshot(admin ? source : query(source, where('assigneeUid', '==', user.uid)), snapshot => {
        activities = new Map(snapshot.docs.map(item => [item.id, item.data()]));
        render(admin);
      }, () => {
        activities.clear();
        render(admin);
        status('No se pudieron cargar las actividades.', true);
      }));
    } catch {
      if (version === session) status('No se pudo verificar el acceso al tablero.', true);
    }
  });
}

start().catch(() => status('No se pudo iniciar la conexión con Firebase.', true));
