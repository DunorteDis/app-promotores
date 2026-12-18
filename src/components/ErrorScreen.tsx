import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

import { AZUL_NOITE } from './LoadingOverlay';

type Props = {
  visible: boolean;
  /** Código técnico do erro (ex.: net::ERR_INTERNET_DISCONNECTED) — ajuda o suporte. */
  detail?: string;
  onRetry: () => void;
};

/**
 * Tela amigável no lugar da página de erro crua do Chromium quando o WebView
 * falha em carregar (sem internet, DNS, servidor fora). Dá contexto pro
 * promotor e um botão de tentar de novo. Visual da abertura (azul-noite + V).
 */
export function ErrorScreen({ visible, detail, onRetry }: Props) {
  if (!visible) return null;
  return (
    <View style={styles.overlay}>
      <Image source={require('../../assets/splash-v.png')} style={styles.logo} resizeMode="contain" />
      <Text style={styles.title}>Sem conexão</Text>
      <Text style={styles.text}>
        Não foi possível carregar o app. Verifique o Wi-Fi ou os dados móveis e tente de novo.
      </Text>
      <TouchableOpacity style={styles.button} onPress={onRetry} activeOpacity={0.8}>
        <Text style={styles.buttonText}>Tentar novamente</Text>
      </TouchableOpacity>
      {detail ? <Text style={styles.detail}>{detail}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: AZUL_NOITE,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
    gap: 12,
  },
  logo: { width: 84, height: 70, marginBottom: 8 },
  title: { color: '#ffffff', fontSize: 20, fontWeight: '700' },
  text: { color: '#c7d0de', fontSize: 15, textAlign: 'center', lineHeight: 22, maxWidth: 320 },
  button: {
    marginTop: 12,
    backgroundColor: '#2961C4',
    paddingHorizontal: 32,
    height: 52,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  detail: { marginTop: 4, color: '#6b7a93', fontSize: 11 },
});
