# Benchmarks

Veja a [comparação direta entre RC1 e RC2 e os experimentos com Rust/Wasm](./lab). O teste ao vivo abaixo usa a RC2. A matriz histórica de tempos foi coletada com a RC1 e a tabela de tamanhos acompanha a compilação atual.

Compare os tempos em milissegundos. Menor é melhor. O padrão mantém confirmações independentes. Auto agrupa chamadas adjacentes em uma transação atômica. Many usa um lote explícito. Compare métodos com as mesmas garantias de falha antes de tirar conclusões.

## Execute localmente

<Lab :start="3"/>

## Medições registradas · RC1

W = gravação, R = leitura. Os percentis usam a posição por arredondamento para cima entre rodadas inteiras. Com poucas amostras, o p95 é sensível a valores extremos. Razão acima de 1 favorece QuarkStore auto. A resolução do relógio varia conforme o motor.

<Results/>

<a href="/results.csv" download>Baixar todas as medianas e p95 em CSV ↘</a>

## Como ler a comparação

| Método | Chamadas medidas | Limite da transação de escrita |
| --- | --- | --- |
| localForage | setItem / getItem | Por chave |
| localForage + plugins | setItems / getItems | Por lote |
| idb-keyval | setMany / getMany | Por lote |
| Dexie | bulkPut / bulkGet | Por lote |
| IndexedDB | put / get | Por lote |
| QuarkStore | set / get | Por chave |
| QuarkStore auto | set / get | Por grupo adjacente |
| QuarkStore many | setMany / getMany | Por lote |
| QuarkStore compat auto | setItem / getItem | Por grupo adjacente |

No Windows, a medição do WebKit usa o perfil reduzido (--compact-webkit) com 3 rodadas de 1.000 registros após um aquecimento. Chromium e Firefox usam 15 após dois aquecimentos. Os testes de 10.000 registros são exclusivos de Chromium e Firefox. Os números são experimentais. As rodadas ocorreram em um computador compartilhado com outras tarefas. Para uma decisão de produção, repita o teste com o dispositivo livre e os seus dados.

## Método

O Playwright roda sem interface em computador. O JSON inclui versões, sistema, CPU, aquecimento, rodadas e amostras. Os dados não representam celulares físicos ou o Safari. Carga, disco, cota, energia e implementação do navegador podem mudar a ordem.

Cada rodada alterna a ordem dos métodos. Abertura, limpeza e geração dos dados ficam fora do tempo. Limpamos a store, gravamos tudo, lemos tudo e conferimos o conteúdo. Texto contém 512 caracteres ASCII. JSON contém texto de 64 KiB e uma etiqueta. Binário usa Uint8Arrays de 64 KiB. Os tempos de abertura e leitura repetida são observações únicas em banco novo do QuarkStore. As variações do heap no Chromium incluem efeitos da coleta de lixo e excluem a memória nativa do IndexedDB.

Nas rodadas concorrentes, localForage e QuarkStore padrão usam Promise.all com uma transação por gravação. Auto e compat auto recebem chamadas equivalentes com agrupamento. Plugins, idb-keyval, Dexie, IndexedDB nativo e many usam lotes. Rodadas sequenciais aguardam cada registro. O perfil de 10.000 itens compara dez lotes consecutivos de 1.000 registros. Use `--stress` para incluir 10.000 gravações independentes, que podem levar vários minutos.

Tamanhos consideram as entradas públicas completas em ES2020 minificado pelo esbuild, gzip nível 9 e Brotli. Cada módulo opcional inclui a lógica compartilhada necessária. A linha combinada deduplica esse código. O escopo varia bastante, especialmente em Dexie e localForage.

```sh
npm ci
npx playwright install chromium firefox webkit
npm run build
npm run bench
npm run test:pack
npm run docs:build
```
