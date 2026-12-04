export const statuses = {
  pendiente: 'Por gestionar', planificacion: 'En planificación',
  en_curso: 'En ejecución', finalizado: 'Finalizado'
};
export const areas = {
  administracion: 'Administración', operaciones: 'Operaciones',
  mantenimiento: 'Mantenimiento', seguridad: 'Seguridad', proyectos: 'Proyectos'
};
export const priorities = { critica: 'Crítica', alta: 'Alta', media: 'Media', baja: 'Baja' };

export function readBackup(data) {
  const { tasks, projects = [] } = Array.isArray(data) ? { tasks: data } : (data ?? {});
  if (!Array.isArray(tasks) || !Array.isArray(projects) || tasks.length + projects.length > 400) {
    throw new Error('Selecciona un respaldo del tablero con hasta 400 proyectos y actividades.');
  }
  const names = new Map();
  for (const item of projects) {
    if (!item?.id || typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 120 || names.has(String(item.id))) {
      throw new Error('El respaldo contiene un proyecto inválido o repetido.');
    }
    names.set(String(item.id), item.name.trim());
  }
  const ids = new Set();
  const items = tasks.map(item => {
    const id = String(item?.id ?? '');
    if (!/^\d{1,16}$/.test(id) || ids.has(id) || typeof item.title !== 'string' || !item.title.trim() || item.title.trim().length > 200) {
      throw new Error('El respaldo contiene una actividad incompleta, repetida o con un título demasiado largo.');
    }
    ids.add(id);
    const phase = item.status === 'bloqueado' ? 'planificacion' : item.status;
    const notes = Array.isArray(item.notes) ? item.notes : [];
    const lastNote = notes.at(-1);
    return {
      id, owner: String(item.owner ?? '').trim(),
      title: item.title.trim(), project: names.get(String(item.projectId)) ?? '',
      description: String(item.description ?? '').slice(0, 10000),
      area: Object.hasOwn(areas, item.area) ? item.area : '',
      priority: Object.hasOwn(priorities, item.priority) ? item.priority : 'media',
      due: /^\d{4}-\d{2}-\d{2}$/.test(item.due) ? item.due : '',
      durationDays: Number.isInteger(item.durationDays) ? Math.max(0, Math.min(3650, item.durationDays)) : 0,
      predecessorIds: Array.isArray(item.predecessorIds) ? item.predecessorIds.map(String).slice(0, 100) : [],
      progress: Number.isInteger(item.progress) ? Math.max(0, Math.min(100, item.progress)) : phase === 'finalizado' ? 100 : 0,
      status: Object.hasOwn(statuses, phase) ? phase : 'pendiente',
      note: String(item.note ?? lastNote?.text ?? (typeof lastNote === 'string' ? lastNote : '')).slice(0, 2000)
    };
  });
  return { projects: [...new Set(names.values())], items };
}

export function ganttRows(tasks) {
  const day = 86400000;
  return tasks.flatMap(task => {
    const end = Date.parse(task.due ?? '');
    if (!Number.isFinite(end)) return [];
    return [{ task, start: end - (Math.max(1, task.durationDays ?? 1) - 1) * day, end }];
  }).sort((a, b) => a.start - b.start);
}
