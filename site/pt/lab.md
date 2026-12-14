# Laboratório de desempenho

O núcleo da RC2 usa IndexedDB nativo. Compare as duas versões e veja o que acontece quando um registro passa por compressão ou muda de formato. Os testes usam dados sintéticos. O pacote npm continua sem WebAssembly.

<Experiments/>

<a href="/lab/engine.csv" download>Tempos do núcleo · CSV ↘</a> · <a href="/lab/codecs.csv" download>Formatos e memória · CSV ↘</a>

## Como o núcleo funciona

Use `getMany(keys)` para listas ou `batching: "atomic"` para chamadas adjacentes. A partir de 32 chaves distintas, o QuarkStore verifica até N + 1 chaves no intervalo solicitado. Se todas as chaves encontradas foram pedidas, uma leitura em bloco traz os valores. O resultado volta à ordem de entrada, com undefined para chaves ausentes. Chaves repetidas continuam recebendo cópias independentes dos objetos.

Quando há chaves intercaladas, a biblioteca lê cada chave pedida após a verificação. Isso evita copiar valores alheios à consulta, com o custo de uma solicitação adicional. O teste esparso seleciona um registro a cada dois. Gravações avulsas seguem independentes. Nos navegadores compatíveis, a confirmação explícita começa assim que todas as gravações síncronas são enviadas. A promessa continua aguardando a confirmação efetiva.

Os testes alternam versões no mesmo banco. getAuto e setAuto agrupam chamadas concorrentes. setIndependent usa uma transação por chave. Na faixa densa, os valores têm 512 caracteres ASCII. Chromium e Firefox usam 1.000 registros, dois aquecimentos e nove rodadas medidas. O WebKit para Windows usa 100 registros, um aquecimento e três rodadas. O resultado desse motor não prevê o desempenho do Safari.

## O que o teste de formatos inclui

A medição começa com um objeto ou vetor de bytes e inclui serialização, conversões e cópias entre JS e Wasm, compressão opcional, gravação de um registro até a confirmação, leitura e reconstrução. Conferimos o conteúdo após o cronômetro. São cinco rodadas após aquecimento. Cada etapa tem a própria mediana. A soma delas pode diferir da mediana do tempo total. Com cinco amostras, p95 é o maior tempo observado.

O catálogo usa dados de produtos reproduzíveis. O caso binário usa bytes pseudoaleatórios de alta entropia. Os tamanhos vão de 1.000 a 10.000.000 bytes. Objetos nativos mantêm as regras da clonagem estruturada. Os métodos baseados em JSON cobrem o modelo de dados do teste. O protótipo MessagePack passa por JSON nas duas direções. Cada módulo Rust é compilado em separado. Zstd usa nível 1 e gzip vem do navegador.

## Memória e inicialização

O tamanho codificado é o número de bytes lógicos. Nos formatos Wasm ele inclui quatro bytes com o tamanho original. O navegador não informa o espaço físico ocupado por um objeto isolado. A coluna Wasm indica a capacidade da memória linear após o processamento. No Chromium, amostramos o heap JS depois de cada etapa e mostramos a mediana dos maiores aumentos sobre o início da rodada. A coleta de lixo pode ocultar alocações. A medição não representa o pico do processo. O traço indica dado indisponível ou inaplicável.

A inicialização é uma observação por módulo em um contexto novo. Separamos compilação, instanciação e o primeiro ciclo curto. O tempo de entrega local está no JSON e fica fora desses tempos. A resolução do relógio pode produzir zeros. Repita no dispositivo e com os dados da sua aplicação antes de escolher um formato.
