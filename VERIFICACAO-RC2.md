# QuarkStore 1.0.0-rc.2

Verificação local de 13/12/2026 em Windows x64. [Abrir o laboratório local](http://127.0.0.1:4173/pt/lab.html) · [Metodologia e reprodução](lab/README.md) · [Histórico da RC1](VERIFICACAO-RC1.md)

## Decisão

Mantivemos a API e o formato nativo dos dados. A RC2 lê conjuntos densos de chaves em bloco e inicia a confirmação de gravações síncronas assim que possível. Cada gravação independente conserva sua transação. O agrupamento atômico continua opcional. Os módulos Wasm são experimentais e ficam em `lab`, fora do pacote npm.

### Testes e custo do pacote

- 22 testes locais com Vitest e fake-indexeddb e 30 testes em navegadores com Playwright passaram. Cobertura de linhas de 98,92% e de ramificações de 96,51%.
- Instalação do pacote em consumidor isolado e verificação ESM, CommonJS e TypeScript. O site foi compilado em português e inglês e conferido nas 30 combinações de dados, tamanho e motor.
- Núcleo minificado com gzip de 2.240 bytes, aumento de 373 bytes sobre a RC1. Núcleo mais compatibilidade com 3.498 bytes. Zero dependências de execução.
- Módulos Rust/Wasm verificados com buffers reutilizados, entradas truncadas, comprimentos incorretos, texto Unicode e cargas grandes. Dados do experimento não são um formato persistente suportado.

## Desempenho do núcleo

Medianas em ms por rodada. Cada célula mostra RC1 → RC2. O teste alternou as implementações no mesmo banco e conferiu os valores recuperados. A RC1 foi compilada a partir do commit `a7ce3f3`. A máquina era compartilhada, então tempos absolutos de execuções diferentes não devem ser combinados.

| Operação | Chromium · 1.000 | Firefox · 1.000 | WebKit Windows · 100 |
| --- | ---: | ---: | ---: |
| getMany, faixa densa | 26,1 → 10,6 | 101 → 14 | 1.520 → 15 |
| get com agrupamento | 24,2 → 9,5 | 105 → 29 | 1.519 → 16 |
| getMany, chaves intercaladas | 23,4 → 26,8 | 76 → 77 | 1.518 → 1.521 |
| setMany | 207 → 213,2 | 82 → 84 | 1.522 → 1.520 |
| set com agrupamento | 462,4 → 429,5 | 94 → 94 | 1.501 → 1.502 |
| set independente | 1.289,2 → 1.195,6 | 328 → 204 | 1.529 → 63 |
| localForage independente | 1.249,4 | 401 | 1.527 |

Chromium e Firefox tiveram duas rodadas de aquecimento e nove medidas. No WebKit para Windows foram uma e três, respectivamente. Os tempos excepcionalmente altos da RC1 nesse ambiente justificam repetir o teste no Safari real antes de generalizar.

A partir de 32 chaves distintas, a RC2 examina até N + 1 chaves antes de ler os valores em bloco. Se uma chave alheia aparece no intervalo, o custo dessa consulta é somado ao das leituras pontuais. Esse é o motivo da regressão no caso esparso. Avaliamos uma contagem prévia e uma amostra de oito chaves. A contagem reduziu a mediana esparsa de 26,7 para 24,4 ms no teste isolado do Chromium, mas aumentou a densa de 8,5 para 9,4 ms e piorou a esparsa no Firefox. Mantivemos a estratégia limitada, que evita buscar valores não solicitados e dispensa uma contagem de toda a faixa.

Resultados brutos do núcleo em [Chromium](lab/results/rc2/engine-chromium.json), [Firefox](lab/results/rc2/engine-firefox.json) e [WebKit](lab/results/rc2/engine-webkit.json). Experimento de seleção em [Chromium](lab/results/probes-chromium.json) e [Firefox](lab/results/probes-firefox.json).

## Rust e WebAssembly

750 ciclos medidos com verificação de conteúdo. Catálogo JSON sintético e bytes pseudoaleatórios, com 1 kB, 10 kB, 100 kB, 1 MB e 10 MB decimais. Um aquecimento por formato e cinco medições por combinação. Cada tempo inclui a conversão inicial, eventuais cópias e compressão, gravação até a confirmação, leitura e reconstrução do valor. As medições de inicialização são separadas.

### Catálogo de 10 MB

| Método | Bytes entregues em vetor no Chromium | Chromium (ms) | Firefox (ms) | WebKit (ms) |
| --- | ---: | ---: | ---: | ---: |
| Objeto nativo | tamanho físico desconhecido | 80,6 | 292 | 145 |
| JSON UTF-8 | 10.000.000 | 128,7 | 202 | 98 |
| LZ4 | 2.407.521 | 132,9 | 279 | 112 |
| Zstandard nível 1 | 1.430.336 | 137,6 | 420 | 154 |
| MessagePack via JSON | 8.377.215 | 287,2 | 1.286 | 346 |
| Gzip do navegador | 1.194.543 | 263,8 | 285 | 178 |

O LZ4 reduziu o vetor em 75,9% e o Zstandard em 85,7% frente ao JSON UTF-8. Nenhum módulo Wasm teve o menor tempo total desse catálogo nos três motores. O objeto nativo foi mais rápido no Chromium. JSON UTF-8 ganhou nos outros dois. Para o binário de 10 MB, todos os métodos de compressão aumentaram o tamanho e o tempo total nos três motores. Uma política automática de compressão teria custos reais para aplicações que já guardam imagens ou outros arquivos compactados.

### Inicialização e memória

| Módulo | Gzip | Memória linear após catálogo de 10 MB |
| --- | ---: | ---: |
| LZ4 | 10.353 B | 22,15 MB |
| Zstandard | 134.514 B | 21,82 MB |
| MessagePack | 65.763 B | 112,20 MB |

O adaptador JS comum adiciona 415 bytes com gzip. O protótipo MessagePack converte por JSON nas duas pontas. Os tempos incluem essa escolha. A memória Wasm indica capacidade linear. O heap JS é amostrado no Chromium e sofre interferência da coleta de lixo. Essas medidas não devem ser somadas nem interpretadas como pico de memória do processo. Os dados de inicialização representam uma observação por módulo e motor, sem representar o tempo de download de uma rede real.

Amostras completas com inicialização, tempos por fase, tamanhos e memória em [Chromium](lab/results/codecs-chromium.json), [Firefox](lab/results/codecs-firefox.json) e [WebKit](lab/results/codecs-webkit.json).

## Uso local

O arquivo ZIP inclui o site compilado. Execute `node scripts/serve.mjs` a partir da pasta extraída. Para usar o pacote, rode `npm install ./quarkstore-idb-1.0.0-rc.2.tgz` na pasta do seu aplicativo após copiar o arquivo para ela. Em um clone, siga o [README](README.md).

SHA-256 do pacote entregue

`d1b4b521995d425f3af5fd9446e7c49b7c0decf4ac8a813bc624d9d261d5f3b4`

A RC2 não foi publicada no npm. A validação de Safari, Android e iOS físicos, pressão real de cota e desempenho em máquina ociosa continua pendente para uma versão estável.
