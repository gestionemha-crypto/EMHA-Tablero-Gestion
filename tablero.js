import { firebaseConfig, loginAliases, loginDomain } from './firebase-config.js';

const $ = id => document.getElementById(id);
const login = $('login');
const submit = login.querySelector('button[type="submit"]');
const create = $('create');
const logout = $('logout');
const statuses = { pendiente: 'Pendiente', en_curso: 'En curso', finalizado: 'Finalizado' };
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
    { getFirestore, collection, doc, onSnapshot, query, where, addDoc, updateDoc, getDoc, serverTimestamp }] =
    await Promise.all([import(sdk + '/firebase-app.js'), import(sdk + '/firebase-auth.js'), import(sdk + '/firebase-firestore.js')]);
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  await setPersistence(auth, browserSessionPersistence);

  let session = 0;
  let subscriptions = [];
  let people = new Map();
  let activities = new Map();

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
    const current = new Set();
    const sorted = [...activities].sort(([, a], [, b]) => a.title.localeCompare(b.title, 'es'));
    for (const [id, task] of sorted) {
      current.add(id);
      let card = [...list.children].find(item => item.dataset.id === id);
      if (!card) {
        card = document.createElement('article');
        card.dataset.id = id;
        const title = node('h3', task.title);
        const owner = node('p', '');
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
          card.append(title, label('Responsable', assignment), form);
        } else card.append(title, owner, form);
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
          if (admin) {
            assignment.replaceChildren(...[...people].map(([uid, name]) => new Option(name, uid)));
            if (!people.has(item.assigneeUid)) assignment.add(new Option('Cuenta no disponible', item.assigneeUid));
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
      if (!card.parentElement) list.append(card);
    }
    for (const card of [...list.children]) if (!current.has(card.dataset.id)) card.remove();
    $('empty').hidden = activities.size > 0;
  }

  create.onsubmit = async event => {
    event.preventDefault();
    const title = create.elements.title.value.trim();
    if (!title) return;
    const button = create.querySelector('button');
    button.disabled = true;
    try {
      await addDoc(collection(db, 'activities'), { title, assigneeUid: create.elements.assignee.value, progress: 0,
        status: 'pendiente', note: '', updatedAt: serverTimestamp(), updatedBy: auth.currentUser.uid });
      create.elements.title.value = '';
      status('Actividad creada.');
    } catch { status('No se pudo crear la actividad.', true); }
    finally { button.disabled = false; }
  };

  onAuthStateChanged(auth, async user => {
    const version = ++session;
    subscriptions.forEach(stop => stop());
    subscriptions = [];
    people = new Map();
    activities = new Map();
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
      status('Sesión activa.');
      $('view-title').textContent = admin ? 'Actividades del equipo' : 'Mis actividades';
      $('board').hidden = false;
      create.hidden = !admin;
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
