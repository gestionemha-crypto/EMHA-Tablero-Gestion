import { firebaseConfig, loginAliases, loginDomain } from './firebase-config.js';
import { readBackup } from './board-data.js';
import { legacyBoard, cloudTask } from './legacy-sync.js';
import { connectProjectWorkspace } from './project-workspace.js?v=9';

const $ = id => document.getElementById(id);
const login = $('login');
const submit = login.querySelector('button[type="submit"]');
const logout = $('logout');
const status = (message, error = false) => {
  $('status').dataset.error = String(error);
  $('status').textContent = message;
};

async function start() {
  if (!['apiKey', 'authDomain', 'projectId', 'appId'].every(key => firebaseConfig[key])) {
    status('El acceso en línea todavía requiere configuración de Firebase.', true);
    return;
  }
  status('Conectando…');
  const sdk = 'https://www.gstatic.com/firebasejs/11.10.0';
  const [{ initializeApp }, { getAuth, setPersistence, browserSessionPersistence, signInWithEmailAndPassword, onAuthStateChanged, signOut }, firestore] =
    await Promise.all([import(sdk + '/firebase-app.js'), import(sdk + '/firebase-auth.js'), import(sdk + '/firebase-firestore.js')]);
  const { getFirestore, collection, doc, onSnapshot, query, where, getDoc, runTransaction, serverTimestamp } = firestore;
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  await setPersistence(auth, browserSessionPersistence);

  let session = 0;
  let subscriptions = [];
  let disconnectProjects;
  let people = new Map();
  let activities = new Map();
  let remoteProjects = new Map();
  let administrator = false;
  let backup = null;
  const adminTools = $('admin-tools');
  const importButton = $('import-backup');
  const backupFile = $('backup-file');
  const backupPreview = $('backup-preview');
  const frame = $('legacy-board');
  const importDialog = $('import-dialog');
  let frameReady = false;
  let syncing = false;
  let baseline;
  let frameRevision = 0;
  let profileName = '';
  const projectKey = name => Array.from(new TextEncoder().encode(name), byte => byte.toString(16).padStart(2, '0')).join('');
  const meta = () => ({ updatedAt: serverTimestamp(), updatedBy: auth.currentUser.uid });
  const fingerprint = data => JSON.stringify(data);
  function publishLegacy(type = 'emha-board', error = '') {
    if (!frameReady || frame.hidden || (syncing && type !== 'emha-saved')) return;
    const knownPeople = new Map(people);
    if (auth.currentUser && profileName) knownPeople.set(auth.currentUser.uid, profileName);
    baseline = { board:legacyBoard(activities, remoteProjects, knownPeople), tasks:new Map(activities), projects:new Map(remoteProjects), knownPeople };
    frame.contentWindow.postMessage({type, revision:++frameRevision, tasks:baseline.board.tasks, projects:baseline.board.projects,
      admin:administrator, usernames:administrator ? [...knownPeople.values()] : [], error}, location.origin);
  }
  window.addEventListener('message', async event => {
    if (event.origin !== location.origin || event.source !== frame.contentWindow || frame.hidden) return;
    const message = event.data;
    if (message?.type === 'emha-ready') {
      frameReady = true;
      publishLegacy();
      return;
    }
    if (message?.type === 'emha-import' && administrator) {
      adminTools.open = true;
      importDialog.showModal();
      return;
    }
    if (message?.type !== 'emha-save' || !baseline || syncing) return;
    if (!Array.isArray(message.tasks) || !Array.isArray(message.projects)) return;
    const version = session;
    const before = baseline;
    const admin = administrator;
    syncing = true;
    let error = '';
    try {
      if (message.revision !== frameRevision) throw new Error('Otro usuario actualizó el tablero. Vuelve a aplicar el cambio.');
      const projectNames = new Map(message.projects.map(project => [project.id, project.name]));
      const oldTasks = new Map(before.board.tasks.map(task => [task.id,task]));
      const writes = [];
      for (const [position, task] of message.tasks.entries()) {
        const old = oldTasks.get(task.id);
        const key = before.board.ids.get(task.id) ?? 'board-' + task.id;
        oldTasks.delete(task.id);
        const moved = admin && position !== before.board.tasks.indexOf(old);
        if (fingerprint(task) === fingerprint(old) && !moved && projectNames.get(task.projectId) === before.board.projectNames.get(task.projectId)) continue;
        const existing = before.tasks.get(key);
        if (!admin && (!old || existing?.assigneeUid !== auth.currentUser.uid)) throw new Error('Sin permiso de edición.');
        const proposed = cloudTask(task, projectNames, before.knownPeople, existing, old);
        if (!admin && task.progress === old.progress && task.status === old.status &&
          fingerprint(task.progressNotes) === fingerprint(old.progressNotes)) continue;
        const values = admin ? {...proposed, projectAccessId:proposed.project?projectKey(proposed.project):'', boardOrder:position} :
          {progress:proposed.progress, status:proposed.status, note:proposed.note, progressNotes:proposed.progressNotes};
        writes.push({collection:'activities', key, existing, values:{...values,...meta()}});
      }
      if (admin) {
        for (const [id] of oldTasks) {
          const key = before.board.ids.get(id);
          writes.push({collection:'activities',key,existing:before.tasks.get(key),remove:true});
        }
        const remaining = new Map(before.projects);
        for (const project of message.projects) {
          const existing = before.projects.get(project.name);
          const previousName = before.board.projectNames.get(project.id);
          const previousProject = before.projects.get(previousName);
          remaining.delete(project.name);
          const managementNote = project.managementNote ?? '';
          if (!existing || (existing.managementNote ?? '') !== managementNote) {
            writes.push({collection:'projects',key:projectKey(project.name),name:project.name,existing,
              values:{name:project.name,managementNote,...(!existing&&previousProject?.participants?{participants:previousProject.participants}:{})}});
          }
        }
        for (const [name, existing] of remaining) writes.push({collection:'projects',key:projectKey(name),name,existing,remove:true});
      }
      if (writes.length) {
        await runTransaction(db, async transaction => {
          const refs = writes.map(write => doc(db, write.collection, write.key));
          const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
          snapshots.forEach((snapshot, index) => {
            const {existing, values, remove} = writes[index];
            const current = snapshot.data();
            if (snapshot.exists() !== Boolean(existing) || (existing && !sameRecord(existing, current, writes[index].collection))) {
              throw new Error('Otro usuario actualizó el tablero. Vuelve a aplicar el cambio.');
            }
            if (remove) transaction.delete(refs[index]);
            else if (existing) transaction.update(refs[index], values);
            else transaction.set(refs[index], values);
          });
        });
        const fresh = await Promise.all(writes.map(write => getDoc(doc(db, write.collection, write.key))));
        if (version !== session) return;
        fresh.forEach((snapshot, index) => {
          const write = writes[index];
          const target = write.collection === 'activities' ? activities : remoteProjects;
          const key = write.collection === 'activities' ? write.key : write.name;
          if (snapshot.exists()) target.set(key, snapshot.data());
          else target.delete(key);
        });
      }
    } catch (failure) {
      error = failure.code === 'permission-denied' ? 'Firebase rechazó el cambio. Revisa tus permisos o los campos.' :
        failure.message?.startsWith('Otro usuario') ? failure.message : 'No se pudo guardar. Revisa la conexión y vuelve a intentar.';
    } finally {
      syncing = false;
      if (session === version) publishLegacy('emha-saved', error);
    }
  });
  function sameRecord(previous, current, collectionName) {
    if (collectionName === 'projects') return previous.name === current.name && (previous.managementNote ?? '') === (current.managementNote ?? '')
      && fingerprint(previous.participants ?? []) === fingerprint(current.participants ?? []);
    if (previous.updatedAt?.isEqual && current.updatedAt) return previous.updatedAt.isEqual(current.updatedAt);
    return fingerprint(previous) === fingerprint(current);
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
        writes.push([doc(db, 'activities', 'import-' + id), {...task, projectAccessId:task.project?projectKey(task.project):'',
          assigneeUid: match?.[0] ?? '', importedOwner: owner.slice(0, 120), ...meta()}]);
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
    disconnectProjects?.();
    disconnectProjects = null;
    const version = ++session;
    subscriptions.forEach(stop => stop());
    subscriptions = [];
    people = new Map();
    activities = new Map();
    remoteProjects = new Map();
    frame.hidden = true;
    frameReady = false;
    frame.removeAttribute('src');
    baseline = null;
    if (importDialog.open) importDialog.close();
    administrator = false;
    backup = null;
    adminTools.hidden = true;
    backupFile.value = '';
    importButton.disabled = true;
    backupPreview.textContent = '';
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
      profileName = member.data()?.username ?? '';
      if (profileName) disconnectProjects = connectProjectWorkspace({db,user,username:profileName,administrator:admin,api:firestore});
      status('Sesión activa.');
      frame.hidden = false;
      frame.src = './gestion.html?v=7';
      adminTools.hidden = !admin;
      if (admin) subscriptions.push(onSnapshot(collection(db, 'projects'), snapshot => {
        remoteProjects = new Map(snapshot.docs.map(item => [item.data().name,item.data()]));
        publishLegacy();
      }, () => status('No se pudieron cargar los proyectos.', true)));
      if (admin) subscriptions.push(onSnapshot(collection(db, 'members'), snapshot => {
        people = new Map(snapshot.docs.filter(item => ['admin','responsable'].includes(item.data().role))
          .map(item => [item.id, item.data().username]));
        publishLegacy();
      }, () => status('No se pudo cargar la lista de responsables.', true)));
      const source = collection(db, 'activities');
      subscriptions.push(onSnapshot(admin ? source : query(source, where('assigneeUid', '==', user.uid)), snapshot => {
        activities = new Map(snapshot.docs.map(item => [item.id, item.data()]));
        publishLegacy();
      }, () => {
        activities.clear();
        publishLegacy();
        status('No se pudieron cargar las actividades.', true);
      }));
    } catch {
      if (version === session) status('No se pudo verificar el acceso al tablero.', true);
    }
  });
}

start().catch(() => status('No se pudo iniciar la conexión con Firebase.', true));
