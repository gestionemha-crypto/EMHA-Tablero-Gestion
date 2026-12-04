function numberKey(text) {
  let hash = 0;
  for (const char of text) hash = (Math.imul(31, hash) + char.codePointAt(0)) >>> 0;
  return hash + 1000000;
}

export function legacyBoard(activities, projects, people) {
  const names = [...new Set([...projects.keys(), ...[...activities.values()].map(task => task.project).filter(Boolean)])];
  const projectNames = new Map();
  const legacyProjects = names.map(name => {
    let id = numberKey(name);
    while (projectNames.has('p' + id)) id++;
    const key = 'p' + id;
    projectNames.set(key, name);
    return {id:key, name, managementNote:projects.get(name)?.managementNote ?? ''};
  });
  const ids = new Map();
  const order = [...activities].sort(([a], [b]) => Number(!/^(import|board)-\d+$/.test(a)) - Number(!/^(import|board)-\d+$/.test(b)) || a.localeCompare(b));
  const tasks = order.map(([key, task]) => {
    let id = Number(/^(?:import|board)-(\d+)$/.exec(key)?.[1] ?? numberKey(key));
    while (ids.has(id)) id++;
    ids.set(id, key);
    const { title, description = '', area = 'administracion', priority = 'media', status, progress, start = '', due = '', durationDays = 0, predecessorIds = [], note = '', updatedAt } = task;
    const day = 86400000;
    const end = Date.parse(due);
    const startDate = start || (Number.isFinite(end) && durationDays > 0 ? new Date(end - (durationDays - 1) * day).toISOString().slice(0,10) : '');
    const progressNotes = task.progressNotes ?? (note ? [{text:note, at:updatedAt?.toDate?.().toISOString() ?? '1970-01-01T00:00:00.000Z'}] : []);
    return {id, title, description, area:area || 'administracion', priority, status, progress, start:startDate, due, durationDays:durationDays || null,
      predecessorIds, progressNotes,
      projectId:legacyProjects.find(project => project.name === task.project)?.id ?? '',
      owner:people.get(task.assigneeUid) ?? (task.assigneeUid ? task.assigneeName ?? 'Asignado a mi usuario' : task.importedOwner ?? '')};
  });
  tasks.sort((a,b) => (activities.get(ids.get(a.id)).boardOrder ?? a.id) - (activities.get(ids.get(b.id)).boardOrder ?? b.id));
  return {tasks, projects:legacyProjects, ids, projectNames};
}

export function cloudTask(task, localProjects, people, existing, before) {
  const owner = task.owner.trim();
  const uid = [...people].find(([, name]) => name.toLocaleLowerCase('es') === owner.toLocaleLowerCase('es'))?.[0];
  const progressNotes = (task.progressNotes ?? []).slice(-50).map(note => ({text:String(note.text).slice(0,2000), at:String(note.at).slice(0,40)}));
  return {
    title: task.title, description: task.description ?? '', area: task.area ?? '', priority: task.priority ?? 'media',
    status: task.status, progress: task.progress,
    start: task.start ?? '', due: task.due ?? '', durationDays: task.durationDays ?? 0, predecessorIds: task.predecessorIds ?? [],
    project: localProjects.get(task.projectId) ?? '',
    assigneeUid: owner === before?.owner ? (existing?.assigneeUid ?? '') : (uid ?? ''),
    importedOwner: owner === before?.owner ? (existing?.importedOwner ?? '') : (uid ? '' : owner),
    progressNotes, note:progressNotes.at(-1)?.text ?? ''
  };
}
