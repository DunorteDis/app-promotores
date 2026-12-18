import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { DunorteWebView } from '@/components/DunorteWebView';
import { AZUL_NOITE } from '@/components/LoadingOverlay';

export default function Index() {
  // Área segura (barra de status em cima, navegação do sistema embaixo) na cor
  // das barras do app, para emendar com o cabeçalho e o menu inferior. Nasce no
  // azul-noite da abertura; o site avisa a cor do tema (claro ou escuro) e ela
  // entra quando a abertura sai (SCRUM-873).
  const [corBarras, setCorBarras] = useState(AZUL_NOITE);
  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: corBarras }]} edges={['top', 'bottom', 'left', 'right']}>
      <DunorteWebView onCorBarras={setCorBarras} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
});
