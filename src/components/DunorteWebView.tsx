import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Linking, StyleSheet, View } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import * as Notifications from 'expo-notifications';
import type { LocationSubscription } from 'expo-location';

import { getBatterySnapshot, subscribeBattery } from '@/services/battery';
import {
  BridgeEvent,
  BridgeRequest,
  BridgeResponse,
  INJECTED_JS,
} from '@/services/bridge';
import { captureImage, openFile, openGallery, pickImages, recordVideo, saveToGallery, sweepStaleCache, type MediaFile } from '@/services/media';
import {
  apagarFoto,
  confirmarFoto,
  guardarFoto,
  limparFotos,
  listarFotos,
  lerThumbFoto,
  subirFoto,
} from '@/services/fotoStore';
import { atualizarPelaPlay, getAppVersion, openUpdateLink, pedirReinicioPlay } from '@/services/appUpdate';
import { aoBaixarPlay, verificarPlay } from '../../modules/play-update';
import {
  getCurrentLocation,
  getLocationDiagnostics,
  openLocationSettings,
  requestIosFullAccuracy,
  requestLocationPermission,
  watchLocation,
} from '@/services/location';
import { configureNetworkProbe, getNetworkSnapshot, subscribeNetwork } from '@/services/network';
import {
  getPushTokenAsync,
  registerForPushNotificationsAsync,
  scheduleLocalNotification,
} from '@/services/notifications';

import { CameraSession } from './CameraSession';
import { ErrorScreen } from './ErrorScreen';
import { AZUL_NOITE, LoadingOverlay } from './LoadingOverlay';
import { ScannerSession, type ScanResult } from './ScannerSession';
import { guardarAgenda, origemDe } from '../lib/datasAgenda';

// Build de desenvolvimento (expo run:android): abre o Vite local via adb
// reverse (localhost no celular = PC). Release (__DEV__ false) segue produção.
// EXPO_PUBLIC_VEXO_URL só no APK de teste (release apontando para a ponte do PC
// pelo cabo, SCRUM-865); o build da Play não define e abre o site de produção.
const TARGET_URL =
  process.env.EXPO_PUBLIC_VEXO_URL || (__DEV__ ? 'http://localhost:8080' : 'https://vexo.dunorte.com.br');
const ORIGEM_SITE = origemDe(TARGET_URL);

type Props = {
  onOnlineChange?: (online: boolean) => void;
  /** Cor das barras do site (cabeçalho/menu) para as faixas do sistema — SCRUM-873. */
  onCorBarras?: (cor: string) => void;
};

// Abertura (SCRUM-865): a camada nativa (LoadingOverlay) fica até o site dizer
// que a primeira tela está pronta. Site antigo, que não manda o aviso de
// suporte, libera a camada quando a página carrega, como antes — com esta folga
// para o aviso, que sai do script do index.html, chegar antes da decisão.
const GRACA_SITE_ANTIGO_MS = 400;
// Dito ao site quando a camada nativa está cobrindo: a abertura dele some (não
// anima por baixo à toa) e sai sem a animação de saída dela.
const MARCA_ABERTURA_NATIVA =
  "window.__vexoAberturaNativa=true;var a=document.getElementById('abertura');if(a)a.classList.add('nativa');true;";
// Depois de mostrar a WebView, a página avisa quando já pintou dois quadros: só
// aí a abertura sai (o 1º desenho da WebView é pesado e fica na prateleira parada).
const SONDA_PINTOU =
  "requestAnimationFrame(function(){requestAnimationFrame(function(){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'abertura.pintou'}))})});true;";
const PINTOU_MAX_MS = 800;
const REVELAR_SEM_PRONTA_MS = 5000;
// Debounce do aviso de offline pro pai (onOnlineChange): blips de sonda/handover
// 5G↔4G duram menos que isso. Voltar online é imediato. A faixa vermelha nativa
// de "sem conexão" saiu (SCRUM-803): quem avisa é o site, pela faixa única de
// status, que sabe o que está na fila — o site recebe o snapshot cru da rede
// pela ponte (network.update) logo abaixo.
const OFFLINE_DEBOUNCE_MS = 4000;

// Só "hsl(h, s%, l%)": é o que o site manda e o que o React Native entende.
const COR_HSL = /^hsl\(\d{1,3}(\.\d+)?, \d{1,3}(\.\d+)?%, \d{1,3}(\.\d+)?%\)$/;

export function DunorteWebView({ onOnlineChange, onCorBarras }: Props) {
  const webRef = useRef<WebView>(null);
  const [loading, setLoading] = useState(true);
  const loadingRef = useRef(true);
  loadingRef.current = loading;
  // Abertura nativa: o site novo avisa que sabe conversar (e se já está salvo
  // para abrir offline); depois, que a primeira tela está pronta.
  const aberturaSiteRef = useRef(false);
  const [concluirAbertura, setConcluirAbertura] = useState(false);
  const [semOffline, setSemOffline] = useState(false);
  // A WebView já existe (1º onLoadStart): a abertura pode começar a animar.
  const [webViewCriada, setWebViewCriada] = useState(false);
  // Com a abertura por cima, a WebView fica transparente (alpha 0 = o Android não
  // a desenha): desenhar a página por baixo, mesmo coberta, custava ~15 ms por
  // quadro e travava a animação por 100–180 ms no 1º desenho e no da 1ª tela.
  // A abertura a mostra com a prateleira cheia e parada (revelarSite).
  const [webVisivel, setWebVisivel] = useState(false);
  const pintouRef = useRef<null | (() => void)>(null);
  // Última cor das barras avisada pelo site; vai para as faixas do sistema
  // quando a abertura sai (antes disso a faixa emenda com a abertura).
  const corBarrasRef = useRef<string | null>(null);
  useEffect(() => {
    if (!loading && corBarrasRef.current) onCorBarras?.(corBarrasRef.current);
  }, [loading, onCorBarras]);
  const [canGoBack, setCanGoBack] = useState(false);

  const batteryUnsubRef = useRef<null | (() => void)>(null);
  const networkUnsubRef = useRef<null | (() => void)>(null);
  const locationSubRef = useRef<LocationSubscription | null>(null);
  // Requests rodam concorrentes (onMessage não enfileira): um unwatch que
  // chega com um watch ainda em voo (parado no await de permissão) era no-op
  // e o watch concluía depois, gravando uma subscription de GPS órfã que
  // ninguém removia. Cada watch/unwatch avança a época; um watch só grava a
  // subscription se ainda for o mais recente — senão remove na hora.
  const locationEpochRef = useRef(0);
  const firstLoadDoneRef = useRef(false);
  const loadingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const offlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sessão de câmera nativa multi-shot (ponte: media.captureSession).
  // `streamPhotos`: quando o caller envia true, emitimos um evento `media.photo`
  // por foto confirmada e retornamos array vazio no resolve final — assim o
  // caller pode iniciar upload em paralelo e não duplica processamento.
  const [cameraSession, setCameraSession] = useState<{
    visible: boolean;
    maxFotos: number;
    initialCount: number;
    streamPhotos: boolean;
  }>({ visible: false, maxFotos: 1, initialCount: 0, streamPhotos: false });
  const sessionResolveRef = useRef<((files: MediaFile[]) => void) | null>(null);

  const handleSessionClose = useCallback((files: MediaFile[]) => {
    sessionResolveRef.current?.(files);
    sessionResolveRef.current = null;
    setCameraSession((prev) => ({ ...prev, visible: false }));
  }, []);

  // Sessão de leitura de código de barras (ponte: scanner.read).
  const [scanner, setScanner] = useState<{ visible: boolean }>({ visible: false });
  const scannerResolveRef = useRef<((result: ScanResult) => void) | null>(null);

  const handleScannerClose = useCallback((result: ScanResult) => {
    scannerResolveRef.current?.(result);
    scannerResolveRef.current = null;
    setScanner({ visible: false });
  }, []);

  // Falha de carga do frame principal (sem internet, DNS, servidor fora).
  // null = sem erro; string = código técnico mostrado discreto na ErrorScreen.
  const [loadError, setLoadError] = useState<string | null>(null);
  // O attempt corrente falhou? Decidido em onError; onLoadEnd usa isso pra
  // saber se pode limpar o loadError (só carga real bem-sucedida limpa).
  const attemptErrorRef = useRef(false);
  // Retry silencioso único por falha: no cold start offline a 1ª navegação
  // perde a corrida pro service worker (que ainda está subindo junto com o
  // processo do WebView) e falha — a 2ª, ~600ms depois, é servida do cache.
  // Sem isto, a ErrorScreen "Sem conexão" piscava por ~1s antes do app abrir.
  const autoRetryUsedRef = useRef(false);

  const clearLoadingTimeout = useCallback(() => {
    if (loadingTimeoutRef.current) {
      clearTimeout(loadingTimeoutRef.current);
      loadingTimeoutRef.current = null;
    }
  }, []);

  // Sem o teto de 8 s que derrubava a camada: com internet lenta ela ficava por
  // cima de uma página ainda vazia. Agora, aos 15 s, a própria camada mostra o
  // aviso de internet lenta com "Tentar de novo" (LoadingOverlay).
  const showLoading = useCallback(() => {
    clearLoadingTimeout();
    setConcluirAbertura(false);
    setWebVisivel(false);
    setLoading(true);
  }, [clearLoadingTimeout]);

  // Prateleira cheia: mostra a WebView por baixo da abertura e espera a página
  // pintar (ou o teto) — o peso do 1º desenho cai com a cena parada.
  const revelarSite = useCallback(
    () =>
      new Promise<void>((ok) => {
        const fim = () => {
          clearTimeout(teto);
          pintouRef.current = null;
          ok();
        };
        const teto = setTimeout(fim, PINTOU_MAX_MS);
        pintouRef.current = fim;
        setWebVisivel(true);
        webRef.current?.injectJavaScript(SONDA_PINTOU);
      }),
    [],
  );

  const hideLoading = useCallback(() => {
    clearLoadingTimeout();
    setConcluirAbertura(false);
    setLoading(false);
  }, [clearLoadingTimeout]);

  // A página carregou. Site novo: a camada espera o "pronta". Site antigo (sem o
  // aviso de suporte): libera depois da folga, como antes do SCRUM-865.
  const liberarSeSiteAntigo = useCallback(() => {
    if (aberturaSiteRef.current || loadingTimeoutRef.current) return;
    loadingTimeoutRef.current = setTimeout(() => {
      loadingTimeoutRef.current = null;
      if (!aberturaSiteRef.current) hideLoading();
    }, GRACA_SITE_ANTIGO_MS);
  }, [hideLoading]);

  const sendResponse = useCallback((response: BridgeResponse) => {
    const script = `window.DunorteNative && window.DunorteNative.__handleMessage(${JSON.stringify(
      JSON.stringify(response),
    )}); true;`;
    webRef.current?.injectJavaScript(script);
  }, []);

  const sendEvent = useCallback((event: BridgeEvent) => {
    const script = `window.DunorteNative && window.DunorteNative.__handleMessage(${JSON.stringify(
      JSON.stringify(event),
    )}); true;`;
    webRef.current?.injectJavaScript(script);
  }, []);

  const handleRequest = useCallback(
    async (req: BridgeRequest) => {
      try {
        switch (req.type) {
          case 'battery.get': {
            const snapshot = await getBatterySnapshot();
            sendResponse({ id: req.id, ok: true, data: snapshot });
            break;
          }
          case 'battery.subscribe': {
            batteryUnsubRef.current?.();
            batteryUnsubRef.current = subscribeBattery((snapshot) =>
              sendEvent({ event: 'battery.update', data: snapshot }),
            );
            const snapshot = await getBatterySnapshot();
            sendResponse({ id: req.id, ok: true, data: snapshot });
            break;
          }
          case 'battery.unsubscribe': {
            batteryUnsubRef.current?.();
            batteryUnsubRef.current = null;
            sendResponse({ id: req.id, ok: true, data: { stopped: true } });
            break;
          }
          case 'location.get': {
            const result = await getCurrentLocation();
            if (result.ok) sendResponse({ id: req.id, ok: true, data: result.location });
            else sendResponse({ id: req.id, ok: false, error: result.error });
            break;
          }
          case 'location.watch': {
            const epoch = ++locationEpochRef.current;
            const granted = await requestLocationPermission();
            if (!granted) {
              sendResponse({ id: req.id, ok: false, error: 'Permissão de localização negada.' });
              break;
            }
            if (epoch !== locationEpochRef.current) {
              sendResponse({ id: req.id, ok: false, error: 'Watch substituído.' });
              break;
            }
            if (locationSubRef.current) {
              locationSubRef.current.remove();
              locationSubRef.current = null;
            }
            const sub = await watchLocation(
              (payload) => sendEvent({ event: 'location.update', data: payload }),
              (error) => sendEvent({ event: 'location.update', data: { error } }),
            );
            if (epoch !== locationEpochRef.current) {
              sub?.remove();
              sendResponse({ id: req.id, ok: false, error: 'Watch substituído.' });
              break;
            }
            locationSubRef.current = sub;
            sendResponse({ id: req.id, ok: true, data: { watching: true } });
            break;
          }
          case 'location.unwatch': {
            locationEpochRef.current += 1;
            locationSubRef.current?.remove();
            locationSubRef.current = null;
            sendResponse({ id: req.id, ok: true, data: { stopped: true } });
            break;
          }
          case 'network.get': {
            const snapshot = await getNetworkSnapshot();
            sendResponse({ id: req.id, ok: true, data: snapshot });
            break;
          }
          case 'network.subscribe': {
            networkUnsubRef.current?.();
            networkUnsubRef.current = subscribeNetwork((snapshot) =>
              sendEvent({ event: 'network.update', data: snapshot }),
            );
            const snapshot = await getNetworkSnapshot();
            sendResponse({ id: req.id, ok: true, data: snapshot });
            break;
          }
          case 'network.unsubscribe': {
            networkUnsubRef.current?.();
            networkUnsubRef.current = null;
            sendResponse({ id: req.id, ok: true, data: { stopped: true } });
            break;
          }
          case 'notifications.requestPermission': {
            const result = await registerForPushNotificationsAsync();
            sendResponse({
              id: req.id,
              ok: result.granted,
              data: result,
              error: result.granted ? undefined : result.error,
            });
            break;
          }
          case 'notifications.getToken': {
            const result = await getPushTokenAsync();
            sendResponse({ id: req.id, ok: true, data: result });
            break;
          }
          case 'notifications.schedule': {
            const payload = (req.payload ?? {}) as {
              title?: string;
              body?: string;
              data?: Record<string, unknown>;
            };
            const notificationId = await scheduleLocalNotification(
              payload.title ?? 'Dunorte Promotores',
              payload.body ?? '',
              payload.data,
            );
            sendResponse({ id: req.id, ok: true, data: { notificationId } });
            break;
          }
          case 'media.capture': {
            const captureResult = await captureImage();
            sendResponse({
              id: req.id,
              ok: true,
              data: { files: captureResult.ok ? captureResult.files : [] },
            });
            break;
          }
          case 'media.pick': {
            const multiple = Boolean(req.payload?.multiple);
            const pickResult = await pickImages(multiple);
            sendResponse({
              id: req.id,
              ok: true,
              data: { files: pickResult.ok ? pickResult.files : [] },
            });
            break;
          }
          case 'media.captureSession': {
            const payload = (req.payload ?? {}) as {
              maxFotos?: number;
              initialCount?: number;
              streamPhotos?: boolean;
            };
            const maxFotos = Math.max(1, Math.min(50, Number(payload.maxFotos) || 5));
            const initialCount = Math.max(0, Number(payload.initialCount) || 0);
            const streamPhotos = Boolean(payload.streamPhotos);

            // Se já tem uma sessão pendente (não deveria), encerra a antiga com array vazio
            // pra não deixar o caller pendurado.
            sessionResolveRef.current?.([]);

            const files = await new Promise<MediaFile[]>((resolve) => {
              sessionResolveRef.current = resolve;
              setCameraSession({ visible: true, maxFotos, initialCount, streamPhotos });
            });
            // Em modo stream, as fotos já foram entregues uma a uma via evento
            // 'media.photo' — devolve array vazio pra evitar processamento dobrado.
            sendResponse({
              id: req.id,
              ok: true,
              data: { files: streamPhotos ? [] : files },
            });
            break;
          }
          case 'scanner.read': {
            // Se já tem uma sessão pendente (não deveria), encerra a antiga
            // como "não leu" pra não deixar o caller pendurado.
            scannerResolveRef.current?.({ codigo: null, formato: null });

            const lido = await new Promise<ScanResult>((resolve) => {
              scannerResolveRef.current = resolve;
              setScanner({ visible: true });
            });
            sendResponse({ id: req.id, ok: true, data: lido });
            break;
          }
          case 'media.recordVideo': {
            const payload = (req.payload ?? {}) as {
              maxDurationSec?: number;
              uploadUrl?: string;
              contentType?: string;
            };
            const result = await recordVideo({
              maxDurationSec: payload.maxDurationSec,
              uploadUrl: String(payload.uploadUrl ?? ''),
              contentType: payload.contentType,
            });
            if (result.ok) {
              sendResponse({ id: req.id, ok: true, data: result });
            } else {
              sendResponse({ id: req.id, ok: false, error: result.error });
            }
            break;
          }
          case 'media.openFile': {
            const payload = (req.payload ?? {}) as {
              base64?: string;
              mimeType?: string;
              fileName?: string;
            };
            const result = await openFile({
              base64: payload.base64 ?? '',
              mimeType: payload.mimeType,
              fileName: payload.fileName,
            });
            if (result.ok) {
              sendResponse({ id: req.id, ok: true, data: { opened: true } });
            } else {
              sendResponse({ id: req.id, ok: false, error: result.error });
            }
            break;
          }
          case 'media.saveToGallery': {
            const payload = (req.payload ?? {}) as {
              base64?: string;
              mimeType?: string;
              fileName?: string;
            };
            const result = await saveToGallery({
              base64: payload.base64 ?? '',
              mimeType: payload.mimeType,
              fileName: payload.fileName,
            });
            if (result.ok) {
              sendResponse({ id: req.id, ok: true, data: { saved: true } });
            } else {
              sendResponse({ id: req.id, ok: false, error: result.error });
            }
            break;
          }
          // ── FOTO NO DISCO ──────────────────────────────────────────────
          // Cada verbo devolve o resultado do fotoStore como está: o `ok`
          // dele já distingue "não deu" de "deu", e a web precisa saber a
          // diferença pra decidir se pode seguir sem a foto.
          case 'foto.guardar': {
            const payload = (req.payload ?? {}) as {
              base64?: string;
              visitaId?: string | number;
              questaoId?: string | number;
            };
            const r = await guardarFoto({
              base64: String(payload.base64 ?? ''),
              visitaId: payload.visitaId,
              questaoId: payload.questaoId,
            });
            if (r.ok) sendResponse({ id: req.id, ok: true, data: r });
            else sendResponse({ id: req.id, ok: false, error: r.error });
            break;
          }
          case 'foto.subir': {
            const payload = (req.payload ?? {}) as {
              fotoId?: string;
              uploadUrl?: string;
              publicUrl?: string;
              contentType?: string;
            };
            const r = await subirFoto({
              fotoId: String(payload.fotoId ?? ''),
              uploadUrl: String(payload.uploadUrl ?? ''),
              publicUrl: payload.publicUrl,
              contentType: payload.contentType,
            });
            // `url` volta preenchida quando a foto JÁ tinha subido antes: a web
            // usa ela e evita um segundo upload da mesma imagem.
            // `ausente` = o arquivo não está mais no aparelho. Vai como SUCESSO
            // com `enviada: false` de propósito: um erro aqui faria a web tentar
            // indefinidamente e o item ficaria preso na fila, travando o
            // check-out por uma foto que não existe mais.
            if (r.ok) sendResponse({ id: req.id, ok: true, data: { enviada: !r.ausente, url: r.url } });
            else sendResponse({ id: req.id, ok: false, error: r.error });
            break;
          }
          case 'foto.confirmar': {
            const payload = (req.payload ?? {}) as { fotoId?: string };
            const r = await confirmarFoto({ fotoId: String(payload.fotoId ?? '') });
            if (r.ok) sendResponse({ id: req.id, ok: true, data: { confirmada: true } });
            else sendResponse({ id: req.id, ok: false, error: r.error });
            break;
          }
          case 'foto.listar': {
            const payload = (req.payload ?? {}) as {
              visitaId?: string | number;
              incluirEnviadas?: boolean;
            };
            const r = await listarFotos(payload);
            sendResponse({ id: req.id, ok: true, data: r });
            break;
          }
          case 'foto.thumb': {
            const payload = (req.payload ?? {}) as { fotoId?: string };
            const r = await lerThumbFoto({ fotoId: String(payload.fotoId ?? '') });
            if (r.ok) sendResponse({ id: req.id, ok: true, data: r });
            else sendResponse({ id: req.id, ok: false, error: r.error });
            break;
          }
          case 'foto.apagar': {
            const payload = (req.payload ?? {}) as { fotoId?: string };
            sendResponse({ id: req.id, ok: true, data: await apagarFoto({ fotoId: String(payload.fotoId ?? '') }) });
            break;
          }
          case 'foto.limpar': {
            const payload = (req.payload ?? {}) as { dias?: number };
            sendResponse({ id: req.id, ok: true, data: await limparFotos(payload) });
            break;
          }
          case 'location.diagnostics': {
            const payload = (req.payload ?? {}) as { request?: boolean };
            const diag = await getLocationDiagnostics(payload.request === true);
            sendResponse({ id: req.id, ok: true, data: diag });
            break;
          }
          case 'location.requestFullAccuracy': {
            const concedeu = await requestIosFullAccuracy();
            sendResponse({ id: req.id, ok: true, data: { fullAccuracy: concedeu } });
            break;
          }
          case 'location.openSettings': {
            const payload = (req.payload ?? {}) as { target?: 'app' | 'services' };
            const result = await openLocationSettings(
              payload.target === 'services' ? 'services' : 'app',
            );
            if (result.ok) {
              sendResponse({ id: req.id, ok: true, data: { opened: true } });
            } else {
              sendResponse({ id: req.id, ok: false, error: result.error });
            }
            break;
          }
          case 'media.openGallery': {
            const result = await openGallery();
            if (result.ok) {
              sendResponse({ id: req.id, ok: true, data: { opened: true } });
            } else {
              sendResponse({ id: req.id, ok: false, error: result.error });
            }
            break;
          }
          case 'app.getVersion': {
            sendResponse({ id: req.id, ok: true, data: getAppVersion() });
            break;
          }
          case 'app.downloadUpdate': {
            const payload = (req.payload ?? {}) as { url?: string };
            const url = String(payload.url ?? '').trim();
            if (!url) {
              sendResponse({ id: req.id, ok: false, error: 'URL da atualização ausente.' });
              break;
            }
            const result = await openUpdateLink(url);
            if (result.ok) {
              sendResponse({ id: req.id, ok: true, data: { opened: true } });
            } else {
              sendResponse({ id: req.id, ok: false, error: result.error });
            }
            break;
          }
          case 'app.cancelUpdate': {
            // ponytail: não há mais download pra cancelar; responde ok pra não quebrar o front.
            sendResponse({ id: req.id, ok: true, data: { cancelled: true } });
            break;
          }
          case 'playUpdate.verificar': {
            sendResponse({ id: req.id, ok: true, data: await verificarPlay() });
            break;
          }
          case 'playUpdate.iniciar': {
            const payload = (req.payload ?? {}) as { tipo?: string };
            const tipo = payload.tipo === 'imediato' ? 'imediato' : 'flexivel';
            sendResponse({ id: req.id, ok: true, data: await atualizarPelaPlay(tipo) });
            break;
          }
          default:
            sendResponse({ id: req.id, ok: false, error: `Tipo desconhecido: ${req.type}` });
        }
      } catch (error) {
        sendResponse({
          id: req.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [sendEvent, sendResponse],
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const parsed = JSON.parse(event.nativeEvent.data);
        // Avisos da abertura (SCRUM-865), sem id: não esperam resposta.
        if (parsed?.type === 'abertura.suporte') {
          aberturaSiteRef.current = true;
          setSemOffline(!parsed.payload?.offline);
          if (loadingRef.current) {
            webRef.current?.injectJavaScript(MARCA_ABERTURA_NATIVA);
            // Rede de segurança: site que ainda espera quadro para avisar
            // (versão em cache) ficaria preso com a WebView sem desenhar.
            setTimeout(() => {
              if (loadingRef.current) setWebVisivel(true);
            }, REVELAR_SEM_PRONTA_MS);
          }
          return;
        }
        if (parsed?.type === 'abertura.pronta') {
          if (loadingRef.current) setConcluirAbertura(true);
          return;
        }
        // SCRUM-884: agenda das datas comemorativas e versão das peças da abertura.
        // Só vale vinda da página do próprio site (um link de fora não manda o app
        // baixar nada); o endereço das peças o app monta (datasAgenda.ts).
        if (parsed?.type === 'datas.agenda') {
          const pagina = event.nativeEvent.url ?? '';
          if (ORIGEM_SITE && (pagina === ORIGEM_SITE || pagina.startsWith(`${ORIGEM_SITE}/`))) {
            void guardarAgenda(parsed.payload, ORIGEM_SITE);
          }
          return;
        }
        if (parsed?.type === 'tema.barras') {
          const cor = parsed.payload?.cor;
          if (typeof cor === 'string' && COR_HSL.test(cor)) {
            corBarrasRef.current = cor;
            // Com a abertura por cima, a faixa fica no azul-noite dela; a cor
            // nova entra quando ela sai (efeito em `loading`).
            if (!loadingRef.current) onCorBarras?.(cor);
          }
          return;
        }
        if (parsed?.type === 'abertura.pintou') {
          pintouRef.current?.();
          return;
        }
        if (parsed && typeof parsed.id === 'string' && typeof parsed.type === 'string') {
          void handleRequest(parsed as BridgeRequest);
        }
      } catch {
        // mensagens não-JSON são ignoradas
      }
    },
    [handleRequest, onCorBarras],
  );

  // Varredura de cache na abertura (fire-and-forget): apaga temporários com
  // 48h+ — fotos/vídeos de sessões antigas que vazaram antes do fix e o
  // histórico já acumulado nos aparelhos (>1GB em alguns promotores).
  useEffect(() => {
    void sweepStaleCache();
  }, []);

  // Download flexível da Play terminou com o app aberto: pergunta se reinicia.
  useEffect(() => aoBaixarPlay(pedirReinicioPlay), []);

  useEffect(() => {
    // Sonda contra o próprio Vexo (em dev, o Vite local via adb reverse):
    // o veredito de "internet alcançável" passa a ser "o app funciona?".
    configureNetworkProbe(TARGET_URL);
    const sub = subscribeNetwork((snapshot) => {
      const isOnline = snapshot.isConnected && snapshot.isInternetReachable !== false;
      if (isOnline) {
        // Voltou: cancela banner pendente e some imediatamente.
        if (offlineTimerRef.current) {
          clearTimeout(offlineTimerRef.current);
          offlineTimerRef.current = null;
        }
        onOnlineChange?.(true);
      } else if (!offlineTimerRef.current) {
        // Caiu: só avisa o pai se continuar fora após o debounce.
        offlineTimerRef.current = setTimeout(() => {
          offlineTimerRef.current = null;
          onOnlineChange?.(false);
        }, OFFLINE_DEBOUNCE_MS);
      }
      // O PWA recebe todo snapshot cru, sem debounce.
      sendEvent({ event: 'network.update', data: snapshot });
    });

    return () => {
      if (offlineTimerRef.current) {
        clearTimeout(offlineTimerRef.current);
        offlineTimerRef.current = null;
      }
      sub();
    };
  }, [onOnlineChange, sendEvent]);

  useEffect(() => {
    const receivedSub = Notifications.addNotificationReceivedListener((notification) => {
      sendEvent({ event: 'notification.received', data: notification });
    });
    const responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
      sendEvent({ event: 'notification.response', data: response });
    });
    return () => {
      receivedSub.remove();
      responseSub.remove();
    };
  }, [sendEvent]);

  useEffect(() => {
    const onBack = () => {
      if (canGoBack) {
        webRef.current?.goBack();
        return true;
      }
      return false;
    };
    const sub = BackHandler.addEventListener('hardwareBackPress', onBack);
    return () => sub.remove();
  }, [canGoBack]);

  useEffect(() => {
    return () => {
      batteryUnsubRef.current?.();
      networkUnsubRef.current?.();
      locationSubRef.current?.remove();
      clearLoadingTimeout();
    };
  }, [clearLoadingTimeout]);

  return (
    <View style={styles.container}>
      <WebView
        ref={webRef}
        source={{ uri: TARGET_URL }}
        style={[styles.webview, loading && !webVisivel ? styles.oculta : null]}
        originWhitelist={['https://*', 'http://*', 'about:*']}
        injectedJavaScriptBeforeContentLoaded={INJECTED_JS}
        injectedJavaScript={INJECTED_JS}
        // O PROCESSO DA WEBVIEW MORRE SEM MATAR O APP — e aí a tela fica branca
        // PARA SEMPRE. No iOS o WKWebView roda num processo separado que o
        // sistema derruba sob pressão de memória (voltar da câmera com a foto
        // grande em trânsito é o gatilho típico); o app segue vivo, a ponte
        // segue respondendo, e o promotor fica olhando uma tela vazia sem nenhum
        // botão, sem erro e sem saída a não ser matar o app na gaveta. No
        // Android o renderer morto derrubava o app inteiro, que reabria sozinho
        // — por isso isto nunca apareceu em teste no aparelho Android.
        onContentProcessDidTerminate={() => webRef.current?.reload()}
        onRenderProcessGone={() => webRef.current?.reload()}
        onMessage={onMessage}
        onLoadStart={({ nativeEvent }) => {
          // NÃO limpar loadError aqui: depois do onError o Android dispara um
          // loadStart fantasma da página interna de erro (chrome-error://) —
          // limpar em qualquer loadStart apagava a ErrorScreen milissegundos
          // depois de ela aparecer. Só marcamos o começo de tentativa REAL.
          const url = nativeEvent.url ?? '';
          if (!url.startsWith('chrome-error') && !url.startsWith('about:')) {
            attemptErrorRef.current = false;
          }
          if (!firstLoadDoneRef.current) showLoading();
          setWebViewCriada(true);
        }}
        onLoadEnd={({ nativeEvent }) => {
          firstLoadDoneRef.current = true;
          // Carga que falhou não libera a camada: o onError já decidiu entre o
          // retry silencioso (camada fica, sem recomeçar a animação) e a ErrorScreen.
          if (!attemptErrorRef.current) liberarSeSiteAntigo();
          // Carga real terminou sem erro → some com a tela de erro (cobre o
          // retry e a recuperação espontânea quando a rede volta).
          const url = nativeEvent.url ?? '';
          if (
            !attemptErrorRef.current &&
            !url.startsWith('chrome-error') &&
            !url.startsWith('about:')
          ) {
            setLoadError(null);
            // Sucesso rearma o retry silencioso pra uma futura queda.
            autoRetryUsedRef.current = false;
          }
        }}
        onLoadProgress={({ nativeEvent }) => {
          if (nativeEvent.progress >= 0.7) liberarSeSiteAntigo();
        }}
        onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
        onError={(syntheticEvent) => {
          const { nativeEvent } = syntheticEvent;
          attemptErrorRef.current = true;
          // 1ª falha: retry silencioso com o loading por cima (cobre a página
          // crua de erro do Chromium). Se falhar de novo, aí sim ErrorScreen.
          if (!autoRetryUsedRef.current) {
            autoRetryUsedRef.current = true;
            showLoading();
            setTimeout(() => webRef.current?.reload(), 600);
            return;
          }
          hideLoading();
          // ErrorScreen no lugar do Alert + página crua do Chromium: mensagem
          // clara pro promotor e botão de tentar de novo.
          setLoadError(nativeEvent.description || 'Falha ao carregar a página.');
        }}
        onHttpError={() => hideLoading()}
        // Navegação do frame principal pra FORA dos domínios do app abre no
        // aplicativo nativo (Maps, Waze, navegador) em vez de dentro da view.
        // Resolve o débito antigo dos botões Maps/Waze abrindo o site na
        // própria WebView e, no iOS, evita o bloqueio do App-Bound Domains
        // (que barraria essas navegações). Subrecursos (imagens/S3/scripts)
        // não passam por aqui — só navegação de página.
        onShouldStartLoadWithRequest={(request) => {
          const url = request.url ?? '';
          if (
            url.startsWith('about:') ||
            url.startsWith('data:') ||
            url.startsWith('blob:') ||
            url.startsWith('chrome-error')
          ) {
            return true;
          }
          const isApp =
            url.startsWith('https://vexo.dunorte.com.br') ||
            url.startsWith('https://promotores.dunorte.com.br') ||
            url.startsWith('http://localhost');
          if ((request.isTopFrame ?? true) && !isApp) {
            Linking.openURL(url).catch(() => {});
            return false;
          }
          return true;
        }}
        // O view de erro PADRÃO do react-native-webview ("Error loading page")
        // aparecia no vão do retry silencioso. Fica só o azul-noite: durante o
        // retry a abertura nativa continua por cima (a carga que falha não a
        // derruba mais); na falha definitiva a ErrorScreen cobre este view.
        renderError={() => <View style={styles.container} />}
        javaScriptEnabled
        domStorageEnabled
        allowsBackForwardNavigationGestures
        pullToRefreshEnabled
        setSupportMultipleWindows={false}
        mediaPlaybackRequiresUserAction={false}
        mixedContentMode="compatibility"
        geolocationEnabled
        thirdPartyCookiesEnabled
        sharedCookiesEnabled
        // iOS: habilita service worker no WKWebView (App-Bound Domains). Exige
        // WKAppBoundDomains no infoPlist (app.json) com os domínios do app.
        // Efeito colateral ACEITO: navegação do frame principal pra domínio
        // fora da lista é bloqueada no iOS (a ponte nativa continua funcionando
        // nos domínios listados). Sem efeito no Android.
        // Build de DESENVOLVIMENTO (teste no Mac com o site local, SCRUM-889):
        // localhost não é domínio do app, então a trava fica desligada — só nele,
        // e lá o service worker (abrir sem internet) não vale. Loja: sempre ligada.
        limitsNavigationsToAppBoundDomains={!__DEV__}
        mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
      />
      {/* ErrorScreen ANTES do LoadingOverlay: durante o retry o loading pinta
          por cima da tela de erro (feedback); se falhar de novo, o loading some
          e a tela de erro reaparece. Sucesso limpa via onLoadEnd. */}
      <ErrorScreen
        visible={loadError != null}
        detail={loadError ?? undefined}
        onRetry={() => {
          showLoading(); // feedback imediato (o guard de 1º load não cobre o retry)
          webRef.current?.reload();
        }}
      />
      <LoadingOverlay
        visible={loading}
        iniciar={webViewCriada}
        concluir={concluirAbertura}
        aoEncher={revelarSite}
        onConcluida={hideLoading}
        semOffline={semOffline}
        onTentarDeNovo={() => webRef.current?.reload()}
      />
      <CameraSession
        visible={cameraSession.visible}
        maxFotos={cameraSession.maxFotos}
        initialCount={cameraSession.initialCount}
        onClose={handleSessionClose}
        onPhotoConfirmed={
          cameraSession.streamPhotos
            ? (file) => sendEvent({ event: 'media.photo', data: file })
            : undefined
        }
      />
      <ScannerSession visible={scanner.visible} onClose={handleScannerClose} />
    </View>
  );
}

// Azul-noite (moldura do app) no contêiner e na WebView: antes do site pintar
// não aparece o branco padrão entre a tela nativa e a abertura do site.
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: AZUL_NOITE },
  webview: { flex: 1, backgroundColor: AZUL_NOITE },
  oculta: { opacity: 0 },
});
