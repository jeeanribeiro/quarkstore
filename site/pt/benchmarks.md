# Benchmarks

Compare a RC4 com localForage, Dexie e idb-keyval. O [laboratório](./lab) também compara três versões do QuarkStore. As [execuções automáticas](https://github.com/jeeanribeiro/quarkstore/actions/workflows/benchmarks.yml) geram relatórios separados em Linux. Os gráficos mostram amostras revisadas e identificam o navegador e o computador de cada série.

Compare os tempos em milissegundos. Menor é melhor. O padrão mantém confirmações independentes. Auto agrupa chamadas adjacentes em uma transação atômica. Many usa um lote explícito. Compare métodos com as mesmas garantias de falha antes de tirar conclusões.

## Execute localmente

<Lab :start="3"/>

## Medições registradas

W = gravação, R = leitura. Os percentis usam a posição por arredondamento para cima entre rodadas inteiras. Com poucas amostras, o p95 é sensível a valores extremos. Razão acima de 1 favorece QuarkStore auto. A resolução do relógio varia conforme o motor.

<Results/>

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

O arquivo da RC4 inclui 15 rodadas após dois aquecimentos. A [execução em Linux](https://github.com/jeeanribeiro/quarkstore/actions/runs/49308974450) usou 1.000 registros nos três motores. No Windows usamos a mesma carga em Chromium e Firefox, com 100 registros em WebKit devido à alta latência por chamada. Esse perfil menor é exploratório e fica fora dos critérios para aprovar a versão estável. Selecione RC1 para ver o histórico com chamadas sequenciais, JSON e dados binários. Compare métodos dentro da mesma execução. Para decidir sobre o uso em produção, repita o teste com o dispositivo livre e os seus dados.

## Método

O Playwright roda sem interface em computador. O JSON inclui versões, sistema, CPU, aquecimento, rodadas e amostras. Os dados não representam celulares físicos ou o Safari. Carga, disco, cota, energia e implementação do navegador podem mudar a ordem.

Cada rodada alterna a ordem dos métodos. Abertura, limpeza e geração dos dados ficam fora do tempo. Limpamos a store, gravamos tudo, lemos tudo e conferimos o conteúdo. Texto contém 512 caracteres ASCII. JSON contém texto de 64 KiB e uma etiqueta. Binário usa Uint8Arrays de 64 KiB. Os tempos de abertura e leitura repetida são observações únicas em banco novo do QuarkStore. As variações do heap no Chromium incluem efeitos da coleta de lixo e excluem a memória nativa do IndexedDB.

Nas rodadas concorrentes, localForage e QuarkStore padrão usam Promise.all com uma transação por gravação. Auto e compat auto recebem chamadas equivalentes com agrupamento. Plugins, idb-keyval, Dexie, IndexedDB nativo e many usam lotes. Rodadas sequenciais aguardam cada registro. O perfil de 10.000 itens compara dez lotes consecutivos de 1.000 registros. Use `--stress` para incluir 10.000 gravações independentes, que podem levar vários minutos.

Tamanhos consideram as entradas públicas completas em ES2020 minificado pelo esbuild, gzip nível 9 e Brotli. Cada módulo opcional inclui a lógica compartilhada necessária. A linha combinada deduplica esse código. O escopo varia bastante, especialmente em Dexie e localForage.

```sh
npm ci
npx playwright install chromium firefox webkit
npm run build
npm run bench:primary
npm run test:pack
npm run docs:build
```
