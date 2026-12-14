# QuarkStore 1.0.0-rc.1

Verificação local em 13 de dezembro de 2026. O pacote está disponível para teste local. Esta versão não foi publicada no npm.

## Como usar

- Para abrir o site pronto, execute `node scripts/serve.mjs` na raiz deste projeto e acesse [o guia local em português](http://127.0.0.1:4173/pt/).
- Para instalar no aplicativo, copie [o pacote](site/public/quarkstore-idb-1.0.0-rc.1.tgz) para a pasta do aplicativo e execute `npm install ./quarkstore-idb-1.0.0-rc.1.tgz`.
- Para compilar e testar novamente, consulte [README](README.md) e [CONTRIBUTING](CONTRIBUTING.md).

## Verificação

| Critério | Resultado |
| --- | --- |
| TypeScript estrito, build e site | Aprovados |
| Lógica com Vitest e fake-indexeddb | 17 de 17 |
| Cobertura de linhas e ramificações | 99.27% e 96.15% |
| Playwright em Chromium, Firefox e WebKit | 24 de 24, oito por navegador |
| Pacote instalado em consumidor isolado | ESM, CommonJS e TypeScript |
| Dependências de execução | Zero |
| Núcleo minificado com gzip | 1867 bytes |
| Núcleo com compatibilidade e gzip | 3134 bytes |
| localForage 1.10.0 completo com gzip | 9794 bytes |
| idb-keyval completo com gzip | 813 bytes |

Os testes incluem leitura e escrita cruzadas com o localForage 1.10.0, blobs, concorrência em duas abas, reversão de lotes, cota simulada, notificações e padrões de acesso inspirados em aplicações reais. Os projetos consumidores externos completos não foram executados.

## Mediana de 1.000 gravações concorrentes

Tempos em ms para textos de 512 caracteres ASCII. LF é o localForage padrão. Auto usa agrupamento atômico opcional e Many usa um lote explícito. Cada item gravado no modo padrão tem sua própria transação. A coluna LF/auto mede a razão de tempo entre garantias de falha diferentes. Na coluna Many/idb-keyval um número menor é melhor.

| Motor | Rodadas | LF | Padrão | Auto | Many | idb-keyval | LF/auto | Many/idb-keyval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 151.0.7922.34 | 15 | 452,50 | 461,20 | 122,70 | 128,70 | 189,40 | 3.69× | 0.68× |
| Firefox 153.0 | 15 | 677,00 | 897,00 | 138,00 | 133,00 | 109,00 | 4.91× | 1.22× |
| WebKit 26.5 | 3 | 17784,00 | 20106,00 | 15468,00 | 15359,00 | 15349,00 | 1.15× | 1.00× |

O modo padrão levou mais tempo que o localForage nos três motores para essa carga. Ele mantém o isolamento de falhas. Ative o agrupamento somente quando for aceitável que um item inválido cancele as demais gravações do grupo. O modo automático superou a meta no Chromium e no Firefox, mas ficou abaixo dela no WebKit para Windows.

A meta é LF/auto de pelo menos 3× e Many/idb-keyval de até 1,25× em cada motor, com pelo menos 15 rodadas medidas depois de dois aquecimentos. O WebKit usa uma amostra exploratória menor no Windows e não cumpre o requisito de amostragem. Nenhum valor representa promessa de ganho em outros dispositivos ou com outros dados.

O perfil de 10.000 registros compara dez lotes de 1.000 em Chromium e Firefox. A tentativa de 10.000 transações independentes no Chromium foi interrompida por duração excessiva. As rodadas foram executadas em uma máquina compartilhada com outras tarefas, em diferentes momentos do desenvolvimento da candidata. Os resultados devem ser reproduzidos em hardware ocioso antes de promover a versão.

[CSV com p50 e p95](site/public/results.csv) · [Chromium](site/public/chromium.json) · [Firefox](site/public/firefox.json) · [WebKit](site/public/webkit.json)

## Antes da versão estável

Validar Safari no macOS, iPhone e Android físicos, cota real de armazenamento, retomada após suspensão e restauração a partir de backup. Reexecutar o perfil completo de desempenho e revisar os critérios em CONTRIBUTING. O módulo de migração atende ao driver IndexedDB. Aplicações que usam WebSQL, localStorage ou plugins precisam de uma etapa própria de exportação e importação.

SHA-256 do pacote

`c76182b90ad6373ccac1452b7d9f802f614a13b7bfc55190b09f98b067ed7483`
