export function connectProjectWorkspace({db, user, username, api}) {
  const {collection, doc, query, where, onSnapshot, getDoc, setDoc, updateDoc, addDoc, arrayUnion, runTransaction, serverTimestamp} = api;
  const element = id => document.getElementById(id);
  const dialog = element('my-projects');
  const opener = element('open-projects');
  const picker = element('project-picker');
  const create = element('project-create');
  const invite = element('project-invite');
  const task = element('project-task');
  const list = element('project-tasks');
  const message = element('project-status');
  const projects = collection(db, 'collaborativeProjects');
  let available = new Map();
  let stopTasks;
  let editing;
  let active = true;
  function notice(text) {
    if (active) message.textContent = text;
  }
  function newTask() {
    task.reset();
    editing = null;
  }
  async function submit(form, work) {
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    try { await work(); }
    catch (error) { notice(error.message || 'No se pudo completar la operación.'); }
    finally { button.disabled = false; }
  }

  function showProject() {
    stopTasks?.();
    newTask();
    list.replaceChildren();
    const project = available.get(picker.value);
    element('project-work').hidden = !project;
    invite.hidden = project?.owner !== user.uid;
    if (!project) return;
    stopTasks = onSnapshot(collection(db, 'collaborativeProjects', picker.value, 'tasks'), snapshot => {
      list.replaceChildren();
      for (const record of snapshot.docs.sort((a,b) => a.data().title.localeCompare(b.data().title, 'es'))) {
        const data = record.data();
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = data.title + ' · ' + data.progress + ' %';
        button.onclick = () => {
          editing = record;
          for (const key of ['title','description','due','status','progress','note']) task.elements[key].value = data[key];
        };
        item.append(button);
        list.append(item);
      }
    }, () => notice('No se pudieron cargar las tareas del proyecto.'));
  }
  const stopProjects = onSnapshot(query(projects, where('participants','array-contains',user.uid)), snapshot => {
    const selected = picker.value;
    available = new Map(snapshot.docs.map(record => [record.id,record.data()]));
    picker.replaceChildren(new Option('Selecciona un proyecto',''), ...snapshot.docs.map(record => new Option(record.data().name,record.id)));
    picker.value = available.has(selected) ? selected : '';
    if (picker.value !== selected || !picker.value) showProject();
  }, () => notice('No se pudieron cargar tus proyectos.'));

  const entry = doc(db,'projectDirectory',username);
  getDoc(entry).then(record => {
    if (!record.exists() && active) return setDoc(entry,{uid:user.uid});
  }).catch(() => notice('No se pudo publicar tu usuario en el directorio de invitaciones.'));

  create.onsubmit = event => {
    event.preventDefault();
    submit(create, async () => {
      const name = create.elements.title.value.trim();
      if (!name) throw new Error('Escribe el nombre del proyecto.');
      await addDoc(projects,{name,owner:user.uid,participants:[user.uid]});
      create.reset();
      notice('Proyecto creado.');
    });
  };
  invite.onsubmit = event => {
    event.preventDefault();
    submit(invite, async () => {
      const projectId = picker.value;
      const target = invite.elements.username.value.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(target)) throw new Error('Escribe el nombre de usuario del tablero.');
      const member = await getDoc(doc(db,'projectDirectory',target));
      if (!member.exists()) throw new Error('Usuario no encontrado en el directorio del tablero.');
      await updateDoc(doc(projects,projectId),{participants:arrayUnion(member.data().uid)});
      invite.reset();
      notice(target + ' ya tiene acceso. Verá el proyecto en Mis proyectos.');
    });
  };
  task.onsubmit = event => {
    event.preventDefault();
    submit(task, async () => {
      const projectId = picker.value;
      const previous = editing;
      const values = Object.fromEntries(new FormData(task));
      values.title = values.title.trim();
      if (!values.title) throw new Error('Escribe el título de la tarea.');
      values.progress = Number(values.progress);
      values.updatedBy = user.uid;
      values.updatedAt = serverTimestamp();
      const target = collection(db,'collaborativeProjects',projectId,'tasks');
      if (previous) {
        const ref = doc(target,previous.id);
        await runTransaction(db,async transaction => {
          const current = await transaction.get(ref);
          if (!current.data()?.updatedAt?.isEqual(previous.data().updatedAt)) throw new Error('La tarea cambió. Ábrela de nuevo para editarla.');
          transaction.update(ref,values);
        });
      } else await addDoc(target,values);
      if (picker.value === projectId) newTask();
      notice('Tarea guardada.');
    });
  };
  picker.onchange = showProject;
  element('project-new-task').onclick = newTask;
  opener.hidden = false;
  opener.onclick = () => dialog.showModal();
  return () => {
    active = false;
    stopProjects();
    stopTasks?.();
    if (dialog.open) dialog.close();
    opener.hidden = true;
    picker.replaceChildren();
    list.replaceChildren();
    element('project-work').hidden = true;
    create.reset();
    invite.reset();
    newTask();
    message.textContent = '';
  };
}
