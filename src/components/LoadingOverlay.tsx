import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
  type ImageSourcePropType,
} from 'react-native';
import { lerAbertura } from '../lib/datasAgenda';

/**
 * Abertura do app (SCRUM-865): cobre a WebView desde o primeiro quadro depois da
 * tela do sistema (app.json → expo-splash-screen), com a mesma cena da abertura
 * do site (index.html, #abertura): o V acende e, embaixo, a caixa abre e os
 * produtos saltam para a prateleira da gôndola, em loop. É nativa para não haver
 * duas telas (o V parado do app e depois a animação do site).
 *
 * Não engasga porque a cena inteira é função de UM relógio (0→1 a cada 4,2 s,
 * em loop no lado nativo), como os keyframes do site: cada produto, as abas, a
 * luz e a opacidade são interpolações dele. O JavaScript só dá a partida — se
 * ele estiver ocupado com o site subindo, a animação nem percebe. E a partida só
 * vem depois que a WebView existe (`iniciar`): criar a WebView trava a linha de
 * desenho por um instante, e até lá a camada é o V parado, igual à tela do sistema.
 *
 * O site avisa pela ponte quando a primeira tela está pronta (`concluir`): o
 * relógio corre até a prateleira cheia (o que falta entra depressa) e a camada
 * sai — nunca corta no meio. As peças (assets/abertura) são recortes da cena do
 * site, em 3x.
 */
export const AZUL_NOITE = '#0A1226';

type Props = {
  visible: boolean;
  /** A WebView já foi criada: pode começar a animar. */
  iniciar?: boolean;
  /** O site avisou que a primeira tela está pronta: completa a prateleira e sai. */
  concluir?: boolean;
  onConcluida?: () => void;
  /**
   * Prateleira cheia, antes de sair: o pai mostra a WebView por baixo e resolve
   * quando a página pintou. O 1º desenho dela é pesado e trava o app inteiro por
   * um instante — com a cena parada, ninguém vê.
   */
  aoEncher?: () => Promise<void>;
  /** Sem o app salvo no aparelho para abrir offline: o aviso de lento explica. */
  semOffline?: boolean;
  onTentarDeNovo?: () => void;
};

export function LoadingOverlay({ visible, ...resto }: Props) {
  if (!visible) return null;
  return <Abertura {...resto} />;
}

const GARRAFA = require('../../assets/abertura/garrafa.png');
const CAIXINHA = require('../../assets/abertura/caixinha.png');
const LATA = require('../../assets/abertura/lata.png');

/**
 * Datas comemorativas (SCRUM-884): no período agendado na central do painel, os
 * produtos ganham as cores da data e o enfeite aparece no V junto com ele. Peças
 * recortadas da abertura do site com html[data-tema] (a garrafa tem 2 a mais em
 * cima: o gargalo do espumante). `enfeite` = caixa dele em relação ao V (112×93).
 */
const PECAS_DATA: Record<string, { produtos: ImageSourcePropType[]; enfeite: ImageSourcePropType; caixa: { left: number; top: number; width: number; height: number }; neve?: boolean }> = {
  natal: {
    produtos: [require('../../assets/abertura/natal/garrafa.png'), require('../../assets/abertura/natal/caixinha.png'), require('../../assets/abertura/natal/lata.png')],
    enfeite: require('../../assets/abertura/natal/enfeite.png'),
    neve: true,
    caixa: { left: 58.9, top: -53.1, width: 90.5, height: 73.1 },
  },
  'ano-novo': {
    produtos: [require('../../assets/abertura/ano-novo/garrafa.png'), require('../../assets/abertura/ano-novo/caixinha.png'), require('../../assets/abertura/ano-novo/lata.png')],
    enfeite: require('../../assets/abertura/ano-novo/enfeite.png'),
    caixa: { left: 49, top: -43.8, width: 93.1, height: 65.1 },
  },
};

/**
 * Neve do Natal (SCRUM-884): flocos leves caindo atrás do V e da gôndola. Um relógio
 * só (0→1 a cada NEVE_MS, no lado nativo) move todos: cada floco tem a sua fase e
 * uma velocidade inteira (1 ou 2 voltas por ciclo), então o modulo emenda sem salto.
 * Os números são fixos (pseudoaleatórios), iguais aos da abertura do site.
 */
const NEVE_MS = 16_000;
const FLOCOS = Array.from({ length: 18 }, (_, i) => {
  const r = (n: number) => (((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1) + 1) % 1;
  return { x: r(1), tam: 3 + r(2) * 3.5, vel: r(3) < 0.4 ? 2 : 1, fase: r(4), balanco: 6 + r(5) * 10, opacidade: 0.35 + r(6) * 0.45 };
});

function Neve({ relogio }: { relogio: Animated.Value }) {
  const { width, height } = useWindowDimensions();
  const flocos = useMemo(
    () =>
      FLOCOS.map((f) => {
        const t = Animated.modulo(Animated.add(Animated.multiply(relogio, f.vel), f.fase), 1);
        return {
          f,
          y: t.interpolate({ inputRange: [0, 1], outputRange: [-12, height + 12] }),
          x: t.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, f.balanco, 0, -f.balanco, 0] }),
        };
      }),
    [relogio, height],
  );
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {flocos.map(({ f, x, y }, i) => (
        <Animated.View
          key={i}
          style={[
            styles.floco,
            { left: f.x * width, width: f.tam, height: f.tam, borderRadius: f.tam / 2, opacity: f.opacidade, transform: [{ translateY: y }, { translateX: x }] },
          ]}
        />
      ))}
    </View>
  );
}

// Linha do tempo do ciclo, em fração do relógio (como os % dos keyframes do site).
const CICLO_MS = 4200;
const ABRE = 0.04; // abas abertas; o 1º produto sai daqui
const PASSO = 0.065; // um produto a cada ~270 ms
const VOO = 0.095; // ~400 ms do fundo da caixa ao espaço
const ASSENTA = 0.015;
const CHEIA = 0.48; // todos no lugar
const LUZ_ENTRA = 0.55; // a luz cruza a gôndola…
const LUZ_SAI = 0.72; // …e sai
const ESVAZIA = 0.84; // começam a sumir…
const VAZIA = 0.89; // …e somem; até 1 a prateleira fica vazia
const ACELERA = 2; // a arrancada final corre 2x mais rápido (3x ficou corrido, 17/12)
const PARTIDA_MAX_MS = 1500; // sem o aviso da WebView, começa assim mesmo
const LENTO_MS = 15_000;

// Espaço na prateleira (left), largura e altura de cada produto, como no site.
// dx = distância do espaço até a boca da caixa (x = 30); alto = altura do arco.
const PRODUTOS = (
  [
    [GARRAFA, 88, 17, 48],
    [GARRAFA, 108, 17, 48],
    [CAIXINHA, 139, 23, 36],
    [CAIXINHA, 165, 23, 36],
    [LATA, 202, 18, 26],
    [LATA, 223, 18, 26],
  ] as const
).map(([img, left, w, h], i) => {
  const dx = 30 - (left + w / 2);
  return { img: img as ImageSourcePropType, left, w, h, ...trilha(i, dx, 20 + 0.12 * Math.abs(dx)) };
});

/**
 * Trilha do produto i no relógio: parado no fundo da caixa, sobe reto até sair
 * dela (1/4 do voo), faz o arco de projétil até o espaço (x reto no tempo, y em
 * parábola — pontos dela, porque a interpolação é por trechos retos) e assenta
 * com um leve amasso.
 */
function trilha(i: number, dx: number, alto: number) {
  const sai = ABRE + PASSO * i;
  const fora = sai + VOO / 4;
  const pousa = sai + VOO;
  const inputRange = [0, sai, fora];
  const xs = [dx, dx, dx];
  const ys = [47, 47, -6];
  for (let k = 1; k <= 8; k++) {
    const u = k / 8;
    inputRange.push(fora + (pousa - fora) * u);
    xs.push(dx * (1 - u));
    ys.push(-6 * (1 - u) - 4 * alto * u * (1 - u));
  }
  inputRange.push(1);
  xs.push(0);
  ys.push(0);
  const amasso = [0, pousa, pousa + ASSENTA * 0.4, pousa + ASSENTA, 1];
  return { inputRange, xs, ys, amasso };
}

function Abertura({ iniciar, concluir, onConcluida, aoEncher, semOffline, onTentarDeNovo }: Omit<Props, 'visible'>) {
  const v = useRef({
    relogio: new Animated.Value(0),
    pulso: new Animated.Value(0),
    neve: new Animated.Value(0),
    entrada: new Animated.Value(0),
    rodape: new Animated.Value(0),
    saida: new Animated.Value(0),
  }).current;
  const estado = useRef({ partiu: false, saindo: false, semMovimento: false, montada: true }).current;
  const [lento, setLento] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [cedo, setCedo] = useState(false);
  // Tema da data pela agenda que o site guardou (leitura de poucos ms; os produtos
  // ainda estão na caixa): as peças baixadas do site; sem elas, as que vêm no app.
  const [pecas, setPecas] = useState<(typeof PECAS_DATA)[string] | null>(null);
  useEffect(() => {
    void lerAbertura().then((a) => {
      if (!estado.montada || !a) return;
      const b = a.baixadas;
      if (b) setPecas({ produtos: b.produtos.map((uri) => ({ uri })), enfeite: { uri: b.enfeite }, caixa: b.caixa, neve: b.neve });
      else if (PECAS_DATA[a.tema]) setPecas(PECAS_DATA[a.tema]);
    });
  }, []);
  // Peça da data que não carrega (arquivo estragado): a abertura volta INTEIRA ao
  // normal — nunca uma comemorativa pela metade (pedido do Christian).
  const voltarAoNormal = () => setPecas(null);
  const concluidaRef = useRef(onConcluida);
  concluidaRef.current = onConcluida;
  const encherRef = useRef(aoEncher);
  encherRef.current = aoEncher;
  const nativo = { useNativeDriver: true } as const;

  const sair = () =>
    Animated.timing(v.saida, { toValue: 1, duration: 380, easing: Easing.bezier(0.3, 0.7, 0.3, 1), ...nativo }).start(() => {
      if (estado.montada) concluidaRef.current?.();
    });

  // Cena parada e cheia: mostra o site por baixo, espera ele pintar e sai.
  const revelarESair = () => {
    void Promise.resolve(encherRef.current?.())
      .catch(() => {})
      .then(() => {
        if (estado.montada) sair();
      });
  };

  // Site pronto: o relógio corre até a prateleira cheia (ou até a luz passar) e para.
  const terminar = () => {
    if (estado.saindo) return;
    estado.saindo = true;
    if (!estado.partiu || estado.semMovimento) return revelarESair();
    v.relogio.stopAnimation((agora) => {
      if (agora >= CHEIA && agora <= ESVAZIA) {
        // A luz no meio da gôndola ficaria parada por cima: deixa ela terminar.
        if (agora <= LUZ_SAI && agora >= LUZ_ENTRA) {
          const duration = ((LUZ_SAI - agora) * CICLO_MS) / ACELERA;
          return Animated.timing(v.relogio, { toValue: LUZ_SAI, duration, easing: Easing.linear, ...nativo }).start(revelarESair);
        }
        return revelarESair();
      }
      // Sumindo: volta (eles reaparecem). Vazia: recomeça do fundo da caixa.
      const de = agora > VAZIA ? 0 : agora;
      if (agora > VAZIA) v.relogio.setValue(0);
      const para = agora > ESVAZIA && agora <= VAZIA ? ESVAZIA : CHEIA;
      const duration = Math.max(120, (Math.abs(para - de) * CICLO_MS) / ACELERA);
      Animated.timing(v.relogio, { toValue: para, duration, easing: Easing.linear, ...nativo }).start(revelarESair);
    });
  };

  const partir = () => {
    if (estado.partiu || estado.saindo) return;
    estado.partiu = true;
    Animated.parallel([
      Animated.timing(v.entrada, { toValue: 1, duration: 550, easing: Easing.bezier(0.3, 0.7, 0.3, 1), ...nativo }),
      Animated.timing(v.rodape, { toValue: 1, duration: 450, delay: 180, easing: Easing.out(Easing.quad), ...nativo }),
    ]).start();
    void AccessibilityInfo.isReduceMotionEnabled().then((reduzir) => {
      if (!estado.montada || estado.saindo) return;
      if (reduzir) {
        // Sem movimento: a gôndola cheia, a caixa fechada e a luz fora, parados.
        estado.semMovimento = true;
        v.relogio.setValue(0.75);
        return;
      }
      Animated.loop(Animated.timing(v.relogio, { toValue: 1, duration: CICLO_MS, easing: Easing.linear, ...nativo })).start();
      Animated.loop(Animated.timing(v.pulso, { toValue: 1, duration: 2400, easing: Easing.linear, ...nativo })).start();
      Animated.loop(Animated.timing(v.neve, { toValue: 1, duration: NEVE_MS, easing: Easing.linear, ...nativo })).start();
    });
  };

  useEffect(() => {
    estado.montada = true;
    const t = setTimeout(() => setCedo(true), PARTIDA_MAX_MS);
    return () => {
      estado.montada = false;
      clearTimeout(t);
      Object.values(v).forEach((x) => x.stopAnimation());
    };
    // Os valores e o estado moram em refs: a animação nasce e morre com a camada.
  }, []);

  useEffect(() => {
    if (iniciar || cedo) partir();
  }, [iniciar, cedo]);

  useEffect(() => {
    if (concluir) terminar();
  }, [concluir]);

  // Internet lenta: depois de 15 s o aviso com "Tentar de novo" ocupa o lugar da gôndola.
  useEffect(() => {
    if (concluir) return;
    const t = setTimeout(() => setLento(true), LENTO_MS);
    return () => clearTimeout(t);
  }, [concluir, tentativa]);

  const r = v.relogio;
  const acende = v.entrada.interpolate({ inputRange: [0, 0.7], outputRange: [0, 1], extrapolate: 'clamp' });
  const escalaMarca = Animated.multiply(
    v.entrada.interpolate({ inputRange: [0, 1], outputRange: [1, 1.32] }),
    v.saida.interpolate({ inputRange: [0, 1], outputRange: [1, 1.17] }),
  );
  const presentes = r.interpolate({ inputRange: [0, ESVAZIA, VAZIA, 1], outputRange: [1, 1, 0, 0] });
  const abas = r.interpolate({ inputRange: [0, ABRE, CHEIA - 0.01, CHEIA + 0.05, 1], outputRange: [0, 1, 1, 0, 0] });

  return (
    <Animated.View
      style={[styles.overlay, { opacity: v.saida.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]}
      pointerEvents={lento ? 'auto' : 'none'}
      accessibilityLabel="Carregando o Vexo"
    >
      {pecas?.neve ? <Neve relogio={v.neve} /> : null}
      <Animated.View style={[styles.marca, { transform: [{ scale: escalaMarca }] }]}>
        <Animated.Image
          source={require('../../assets/abertura/v-brilho.png')}
          style={[styles.brilho, { opacity: v.pulso.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 0.55, 0] }) }]}
        />
        <Image source={require('../../assets/splash-v.png')} style={styles.v} resizeMode="contain" />
        <Animated.Image source={require('../../assets/abertura/v.png')} style={[styles.v, styles.cima, { opacity: acende }]} resizeMode="contain" />
        {pecas ? <Animated.Image source={pecas.enfeite} onError={voltarAoNormal} style={[styles.cima, pecas.caixa, { opacity: acende }]} /> : null}
      </Animated.View>

      {lento ? (
        <View style={styles.lento}>
          <Text style={[styles.lentoTexto, styles.lentoForte]}>A internet está lenta e o Vexo ainda está carregando.</Text>
          {semOffline ? (
            <Text style={styles.lentoTexto}>
              Este aparelho ainda não tem o app salvo para abrir sem internet. Tente com Wi-Fi ou num lugar com sinal
              melhor: depois de abrir uma vez, ele passa a abrir mesmo sem internet.
            </Text>
          ) : null}
          <TouchableOpacity
            style={styles.botao}
            activeOpacity={0.8}
            onPress={() => {
              setLento(false);
              setTentativa((n) => n + 1);
              onTentarDeNovo?.();
            }}
          >
            <Text style={styles.botaoTexto}>Tentar de novo</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <Animated.View
          style={[
            styles.rodape,
            { opacity: v.rodape, transform: [{ translateY: v.rodape.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] },
          ]}
        >
          <Text style={styles.nome}>VEXO</Text>
          <View style={styles.gondola}>
            <Image source={require('../../assets/abertura/gondola.png')} style={styles.fundo} />
            {PRODUTOS.map((p, i) => (
              <Animated.Image
                key={i}
                source={pecas ? pecas.produtos[i >> 1] : p.img}
                onError={pecas ? voltarAoNormal : undefined}
                style={[
                  styles.produto,
                  {
                    left: p.left,
                    width: p.w,
                    height: p.h + (pecas && i < 2 ? 2 : 0),
                    opacity: presentes,
                    transform: [
                      { translateX: r.interpolate({ inputRange: p.inputRange, outputRange: p.xs }) },
                      { translateY: r.interpolate({ inputRange: p.inputRange, outputRange: p.ys }) },
                      { scaleX: r.interpolate({ inputRange: p.amasso, outputRange: [1, 1, 1.08, 1, 1] }) },
                      { scaleY: r.interpolate({ inputRange: p.amasso, outputRange: [1, 1, 0.86, 1, 1] }) },
                    ],
                  },
                ]}
              />
            ))}
            <View style={styles.luz}>
              <Animated.Image
                source={require('../../assets/abertura/luz.png')}
                style={[
                  styles.faixaLuz,
                  { transform: [{ translateX: r.interpolate({ inputRange: [0, LUZ_ENTRA, LUZ_SAI, 1], outputRange: [-80, -80, 200, 200] }) }] },
                ]}
              />
            </View>
            <View style={styles.caixa}>
              <Image source={require('../../assets/abertura/caixa.png')} style={styles.caixaImg} />
              <Animated.View
                style={[styles.aba, styles.abaE, { transform: [{ rotate: abas.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '-135deg'] }) }] }]}
              />
              <Animated.View
                style={[styles.aba, styles.abaD, { transform: [{ rotate: abas.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '135deg'] }) }] }]}
              />
            </View>
          </View>
        </Animated.View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: AZUL_NOITE,
    justifyContent: 'center',
    alignItems: 'center',
  },
  // Nasce no tamanho da tela do sistema (112) e cresce até 1,32, como no site.
  marca: { width: 112, height: 93 },
  floco: { position: 'absolute', top: 0, backgroundColor: '#ffffff' },
  v: { width: 112, height: 93 },
  cima: { position: 'absolute', left: 0, top: 0 },
  brilho: { position: 'absolute', left: -28, top: -28, width: 168, height: 148 },
  rodape: { position: 'absolute', left: 0, right: 0, top: '50%', marginTop: 96, alignItems: 'center' },
  // letterSpacing também entra depois do O: o paddingLeft devolve o centro.
  nome: { fontSize: 17, lineHeight: 25, fontWeight: '600', letterSpacing: 9.35, paddingLeft: 9.35, color: 'rgba(230, 235, 243, 0.9)' },
  // Cena 260×108: base (0–40), prateleira (40–48), produtos de pé em 48.
  gondola: { width: 260, height: 108, marginTop: 26 },
  fundo: { position: 'absolute', left: 0, top: 0, width: 260, height: 108 },
  produto: { position: 'absolute', bottom: 48, zIndex: 1, transformOrigin: 'bottom' },
  luz: { position: 'absolute', left: 70, width: 186, bottom: 48, height: 60, overflow: 'hidden', zIndex: 2 },
  faixaLuz: { position: 'absolute', top: -10, left: 0, width: 72, height: 80 },
  // A caixa fica na frente de tudo: esconde os produtos que ainda não saíram.
  caixa: { position: 'absolute', left: 0, bottom: 0, width: 60, height: 50, zIndex: 3 },
  caixaImg: { width: 60, height: 50 },
  aba: { position: 'absolute', top: -4, width: 30, height: 4, borderRadius: 1, backgroundColor: '#c99a5f' },
  abaE: { left: 0, transformOrigin: 'left' },
  abaD: { right: 0, transformOrigin: 'right' },
  lento: { position: 'absolute', left: 24, right: 24, top: '50%', marginTop: 96, alignItems: 'center' },
  lentoTexto: { maxWidth: 300, marginBottom: 8, color: '#c7d0de', fontSize: 14, lineHeight: 21, textAlign: 'center' },
  lentoForte: { color: '#fff', fontWeight: '700' },
  botao: { marginTop: 8, height: 44, paddingHorizontal: 24, borderRadius: 12, backgroundColor: '#2961c4', justifyContent: 'center' },
  botaoTexto: { color: '#fff', fontSize: 14, fontWeight: '600' },
});
