import * as FileSystem from 'expo-file-system/legacy';

/**
 * Datas comemorativas (SCRUM-884): o site manda pela ponte (`datas.agenda`) a agenda
 * e, de cada data dela que tem arte, a versão das peças da abertura. O app guarda e
 * baixa as peças em segundo plano, para a ABERTURA da próxima vez já sair com o
 * tema — ela aparece antes do site carregar — sem atualizar o app a cada data nova.
 *
 * Segurança: só vale mensagem da página do próprio site (DunorteWebView confere) e
 * o app NÃO aceita endereço vindo dela: monta `<site do app>/datas/<tema>/<peça>.png`
 * com tema e versão filtrados (letras/hífen; hexadecimal). Só imagem PNG/WebP até
 * 300 KB, no máximo 4 datas; o nome do arquivo no aparelho é montado aqui. O que
 * saiu da agenda (ou mudou de versão) é apagado.
 */
export type PeriodoAgenda = { tema: string; inicio: string; fim: string };
export type Caixa = { left: number; top: number; width: number; height: number };
export type PecasTema = { versao: string; caixa: Caixa; neve: boolean };
export type AberturaDoDia = {
  tema: string;
  baixadas: { produtos: string[]; enfeite: string; caixa: Caixa; neve: boolean } | null;
};

const ARQUIVOS = ['garrafa', 'caixinha', 'lata', 'enfeite'] as const;
const AGENDA = `${FileSystem.documentDirectory}datas-agenda.json`;
const PASTA = `${FileSystem.documentDirectory}datas/`;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TEMA = /^[a-z-]{2,30}$/;
const VERSAO = /^[0-9a-f]{6,40}$/;
const MAX_TEMAS = 4;
const MAX_BYTES = 300_000;
const ESPERA_MS = 5_000; // baixa depois que o app abriu: não divide a rede com a abertura

/** Só o que tem cara de período (vem da página e do disco). */
export function limparAgenda(dados: unknown): PeriodoAgenda[] {
  if (!Array.isArray(dados)) return [];
  return dados
    .filter(
      (p): p is PeriodoAgenda =>
        !!p && typeof p.tema === 'string' && TEMA.test(p.tema) && ISO.test(p.inicio) && ISO.test(p.fim) && p.inicio <= p.fim,
    )
    .slice(0, 50)
    .map(({ tema, inicio, fim }) => ({ tema, inicio, fim }));
}

const numero = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;

/** Versão e posição do enfeite de cada data (no máximo 4); o resto é descartado. */
export function limparPecas(dados: unknown): Record<string, PecasTema> {
  const saida: Record<string, PecasTema> = {};
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return saida;
  for (const [tema, p] of Object.entries(dados as Record<string, Partial<PecasTema>>).slice(0, MAX_TEMAS)) {
    const c = p?.caixa;
    if (!TEMA.test(tema) || typeof p?.versao !== 'string' || !VERSAO.test(p.versao) || !c) continue;
    if (!numero(c.left, -300, 300) || !numero(c.top, -300, 300) || !numero(c.width, 1, 400) || !numero(c.height, 1, 400)) continue;
    saida[tema] = { versao: p.versao, neve: p.neve === true, caixa: { left: c.left, top: c.top, width: c.width, height: c.height } };
  }
  return saida;
}

export function hojeLocal(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function temaDeHoje(agenda: PeriodoAgenda[], hoje = hojeLocal()): string | null {
  return agenda.find((p) => p.inicio <= hoje && hoje <= p.fim)?.tema ?? null;
}

/** Origem (esquema + host + porta) do site que o app abre. */
/** (com '@' ou '\\' no lugar do host não vale: o host de verdade seria outro) */
export const origemDe = (url: string) => /^(https?:\/\/[^/?#@\\]+)(?=[/?#]|$)/.exec(url)?.[1] ?? '';

/** Nome do arquivo no aparelho: montado aqui com tema e versão já filtrados. */
const nomeArquivo = (tema: string, versao: string, peca: string) => `${tema}-${versao}-${peca}.png`;

export async function guardarAgenda(payload: unknown, origemSite: string): Promise<void> {
  const dados = payload as { periodos?: unknown; pecas?: unknown } | null;
  const periodos = limparAgenda(dados?.periodos);
  const pecas = limparPecas(dados?.pecas);
  for (const tema of Object.keys(pecas)) if (!periodos.some((p) => p.tema === tema)) delete pecas[tema];
  try {
    await FileSystem.writeAsStringAsync(AGENDA, JSON.stringify({ periodos, pecas }));
  } catch {
    return; // sem espaço: a próxima abertura sai normal
  }
  setTimeout(() => void baixarPecas(pecas, origemSite), ESPERA_MS);
}

let baixando = false;
async function baixarPecas(pecas: Record<string, PecasTema>, origemSite: string): Promise<void> {
  if (baixando || !origemSite) return;
  baixando = true;
  try {
    await FileSystem.makeDirectoryAsync(PASTA, { intermediates: true }).catch(() => {});
    const manter = new Set<string>();
    for (const [tema, p] of Object.entries(pecas)) {
      for (const peca of ARQUIVOS) {
        const nome = nomeArquivo(tema, p.versao, peca);
        manter.add(nome);
        const destino = PASTA + nome;
        if ((await FileSystem.getInfoAsync(destino)).exists) continue; // já baixada (a versão está no nome)
        const temp = `${destino}.baixando`;
        try {
          const r = await FileSystem.downloadAsync(`${origemSite}/datas/${tema}/${peca}.png?v=${p.versao}`, temp);
          const tipo = (r.headers['Content-Type'] ?? r.headers['content-type'] ?? '').toLowerCase();
          const info = await FileSystem.getInfoAsync(temp);
          if (r.status === 200 && /^image\/(png|webp)\b/.test(tipo) && info.exists && info.size <= MAX_BYTES) {
            await FileSystem.moveAsync({ from: temp, to: destino });
          } else {
            await FileSystem.deleteAsync(temp, { idempotent: true });
          }
        } catch {
          await FileSystem.deleteAsync(temp, { idempotent: true }).catch(() => {});
        }
      }
    }
    // Versões velhas e datas que saíram da agenda.
    for (const f of await FileSystem.readDirectoryAsync(PASTA).catch(() => [] as string[])) {
      if (!manter.has(f)) await FileSystem.deleteAsync(PASTA + f, { idempotent: true }).catch(() => {});
    }
  } finally {
    baixando = false;
  }
}

/** Tema de hoje e, se já estiverem no aparelho, as peças baixadas dele. */
export async function lerAbertura(): Promise<AberturaDoDia | null> {
  let dados: unknown;
  try {
    dados = JSON.parse(await FileSystem.readAsStringAsync(AGENDA));
  } catch {
    return null; // ainda não guardou (1ª vez) ou arquivo estragado
  }
  const antigo = Array.isArray(dados); // APK anterior guardava só a lista de períodos
  const d = dados as { periodos?: unknown; pecas?: unknown };
  const tema = temaDeHoje(limparAgenda(antigo ? dados : d?.periodos));
  if (!tema) return null;
  const p = antigo ? undefined : limparPecas(d?.pecas)[tema];
  if (!p) return { tema, baixadas: null };
  const uris = ARQUIVOS.map((a) => PASTA + nomeArquivo(tema, p.versao, a));
  const existem = await Promise.all(uris.map((u) => FileSystem.getInfoAsync(u).then((i) => i.exists, () => false)));
  if (!existem.every(Boolean)) return { tema, baixadas: null };
  return { tema, baixadas: { produtos: uris.slice(0, 3), enfeite: uris[3], caixa: p.caixa, neve: p.neve } };
}
