// Fuso do app (as datas do banco são "horário de parede" desse fuso)
export const APP_TZ = process.env.APP_TZ || 'America/Sao_Paulo';

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TZ,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

/** Data e hora de agora no fuso do app: { data: 'YYYY-MM-DD', hora: 'HH:MM' } */
export function agora() {
  const p = Object.fromEntries(fmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { data: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` };
}

/** Soma dias a uma data 'YYYY-MM-DD'. */
export function somarDias(data, dias) {
  const [a, m, d] = data.split('-').map(Number);
  const dt = new Date(Date.UTC(a, m - 1, d + dias));
  return dt.toISOString().slice(0, 10);
}
