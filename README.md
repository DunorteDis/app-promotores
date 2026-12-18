# app-promotores

App do promotor (Vexo): casca Expo / React Native que abre o site do Vexo
(`front-promotores`) num WebView, com a abertura nativa e a ponte para câmera,
localização, fotos sem internet e notificações.

## Testar no iPhone pelo Mac

Precisa de: macOS com Xcode 16 ou mais novo (e o simulador de iOS), Node 20+,
CocoaPods (`brew install cocoapods`) e o [bun](https://bun.sh) 1.3 para o site.

### 1. O site novo rodando no Mac (antes de ir para a produção)

```sh
cd front-promotores
bun install --frozen-lockfile
VITE_API_BASE_URL=/api bun run dev      # http://localhost:8080
```

O `/api` desse servidor vai para a API de **produção** (ou para `VEXO_API=...`),
como o nginx faz no servidor. O login e tudo o que for feito no teste é de verdade.

### 2. O app no simulador (build de desenvolvimento)

```sh
cd app-promotores
npm ci
npx expo prebuild -p ios --clean
npx expo run:ios
```

O build de desenvolvimento abre `http://localhost:8080` (o site do passo 1). Nele a
trava de domínios do iOS fica desligada para abrir o site local, então "abrir sem
internet" só vale no build de Release.

### 3. Como vai para a loja (Release, site de produção)

```sh
npx expo run:ios --configuration Release            # simulador
npx expo run:ios --configuration Release --device   # iPhone no cabo (equipe Apple da empresa)
```

### O que conferir no iOS

- Abertura: o V acende e a gôndola enche; nas datas agendadas, o enfeite e a neve.
- Login no claro e no escuro, a cena da loja e a troca de tema.
- Check-in (pede localização), câmera, galeria e salvar foto na galeria.
- Fotos com o iPhone em modo avião: ficam na fila e sobem quando a internet volta.
- Notificações.
- Release: depois de abrir uma vez com internet, o app abre em modo avião.

## Publicar

Versão desta entrega: **1.1.4** — iOS build **24**, Android versionCode **16**
(sobe o último número, como nas anteriores). O `eas.json` tem `autoIncrement` no
perfil `production`: confira na loja se o número de build não subiu duas vezes.

```sh
eas build --platform android --profile production   # AAB para a Play Console
eas build --platform ios --profile production
eas submit --platform ios --latest                  # manda o build para a App Store Connect
```

Antes de mandar para a revisão da Apple: nas notas para o revisor, o e-mail e a
senha de um promotor de teste (o app só funciona logado); política de privacidade
em https://vexo.dunorte.com.br/privacidade; e o texto do que há de novo.

**Atualização pelo ar** (só código e imagens, para quem já está na 1.1.4):

```sh
eas update --channel production --message "o que mudou"
```

Datas comemorativas: arte nova de abertura sai com o deploy do site (o app baixa as
peças sozinho; ver `front-promotores/scripts/gerar-pecas-abertura.mjs`), sem
atualização do app.
