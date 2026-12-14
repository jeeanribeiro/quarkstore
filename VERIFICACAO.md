# QuarkStore 1.0.0-rc.4

Verificação em 14/12/2026. [Laboratório local](http://127.0.0.1:4173/pt/lab.html) · [Como reproduzir](lab/README.md) · [RC3](VERIFICACAO-RC3.md) · [RC2](VERIFICACAO-RC2.md)

## Fechamento e sincronização

A RC3 fechava o BroadcastChannel antes de terminar uma gravação pendente. O valor podia estar confirmado no banco sem que outra aba recebesse o aviso. A RC4 desativa os ouvintes locais e recusa novos pedidos imediatamente. Mantém o canal de saída até as gravações já aceitas terminarem e envia avisos apenas das confirmadas. Uma operação rejeitada também libera o canal. O teste entre duas abas passou no Chromium, Firefox e WebKit.

O conserto cobre `store.close()` com a página ativa. Ao encerrar uma aba, matar o processo ou desligar o aparelho, o navegador pode interromper o código. Aguarde a gravação antes de navegar e releia o banco ao retomar a aplicação. BroadcastChannel não fornece entrega garantida.

## Verificação de integridade

| Ambiente | Verificações | Resultado |
| --- | --- | --- |
| [Modelo determinístico](lab/results/random.json) | Quatro sementes com 500 mil chamadas por semente, usando fake-indexeddb | 2 milhões de chamadas, 468 conferências completas do estado, 273 lotes cancelados como esperado |
| [Chrome instalado](lab/results/random-chrome.json) | 250 grupos de 4.000 chamadas, com outra instância conferindo cada grupo | 1 milhão de chamadas, 15 lotes cancelados como esperado |
| [Firefox do Playwright](lab/results/random-firefox.json) | Mesma carga, semente independente | 1 milhão de chamadas, 15 lotes cancelados como esperado |
| Testes locais | 29 de lógica e 36 de navegador | 65 aprovados, cobertura de 99,06% das linhas e 96,61% das ramificações da suíte de lógica |
| [Android físico](lab/results/device-android.json) | Chrome 158, página temporária na rede local | 7 verificações aprovadas |
| [iPhone físico](lab/results/device-iphone.json) | Safari 16.6.2, página temporária na rede local | 7 verificações aprovadas em 282 ms |

Depois de receber o resultado completo do iPhone, o servidor local falhou ao tratar uma requisição tardia durante o encerramento. O servidor agora descarta envios duplicados e responde com HTTP 410 a pedidos que chegam durante o fechamento. O teste de regressão separado em `node --test lab/device.test.mjs` reproduziu o erro antes da correção e passou depois. A alteração afeta apenas a ferramenta de testes. O pacote da biblioteca permaneceu idêntico.

As 4 milhões de chamadas incluem falhas intencionais. Uma transação pode conter várias chamadas. A referência foi um Map independente. Testamos leituras, gravações, exclusões, lotes, substituições, retornos e falhas de clonagem. A bateria simulada também incluiu atualizações, limpeza e consultas de presença. Nenhuma divergência foi observada. Os testes de celular cobrem leituras esparsas, binários, cancelamento atômico, isolamento, incrementos, sincronização ao fechar e reabertura na mesma página. Não cobrem reiniciar o sistema ou suspender o aplicativo.

## Pressão de armazenamento, interrupção e concorrência

| Navegador no Windows | Abas | Incrementos conferidos | Estado após pedido de interrupção do worker | Cota de 1 MiB |
| --- | ---: | ---: | --- | --- |
| [Chrome 159](lab/results/resilience-chrome.json) | 8 | 2.048 | Novo completo | Rejeitou e recuperou |
| [Edge 159](lab/results/resilience-msedge.json) | 8 | 2.048 | Novo completo | Rejeitou e recuperou |
| [Chromium 151](lab/results/resilience-chromium.json) | 8 | 2.048 | Novo completo | Rejeitou e recuperou |
| [Firefox 153](lab/results/resilience-firefox.json) | 8 | 2.048 | Anterior completo | Sem simulação de cota |
| [WebKit 26.5](lab/results/resilience-webkit.json) | 4 | 240 | Anterior completo | Sem simulação de cota |

Foram 8.432 incrementos concorrentes e outras 8.432 chaves individuais conferidas. Todos os números apareceram exatamente uma vez em cada teste. Cada aba também tentou um lote inválido. Uma exceção durante a clonagem do segundo item reverteu o primeiro. Em outro teste, solicitamos o encerramento de um worker durante a gravação. O navegador podia confirmar o lote antes de encerrar ou descartá-lo inteiro. Não houve estado parcial. A próxima gravação funcionou.

A cota foi limitada por origem pelo protocolo de desenvolvimento do navegador em perfis isolados. Um lote com 5 MiB de bytes aleatórios provocou `QuotaExceededError`. O valor anterior permaneceu intacto. Após restaurar o limite e recarregar a página, o banco aceitou uma nova gravação. O disco do notebook não foi preenchido.

## Desempenho

A RC4 reconhece IDs numéricos espaçados com sufixo comum e usa a indicação de uma lacuna antes de construir o mapa de chaves quando possível. Mantém as leituras na transação atual. Em `setMany`, captura chaves e valores em dois vetores e detecta chaves estritamente crescentes na mesma passagem. A API, a durabilidade padrão e o isolamento das gravações avulsas foram preservados.

Cada célula mostra as medianas RC3 → RC4 em ms e, entre parênteses, a mediana das diferenças pareadas RC4 menos RC3. Uma diferença negativa indica menor latência na RC4. Foram duas séries de 15 pares com ordem inicial invertida, 1.000 operações por rodada e bancos novos. As diferenças pareadas podem divergir da subtração das duas medianas.

| Operação | Chromium | Firefox |
| --- | ---: | ---: |
| Primeira leitura com sufixo | 41,2 → 35,9 (−4,8) | 80,5 → 79 (−1) |
| Outra leitura com sufixo | 35,7 → 35,35 (−0,75) | 77,5 → 77 (−2,5) |
| IDs numéricos espaçados | 36 → 36,25 (+0,7) | 77,5 → 78,5 (+0,5) |
| setMany, chaves únicas | 62,6 → 57 (−0,3) | 83 → 84,5 (+1,5) |
| set agrupado, chaves únicas | 75,8 → 68,7 (−1,2) | 93 → 95 (+1,5) |
| setMany, repetidas | 8,05 → 7,1 (−0,9) | 10 → 10 (0) |
| set agrupado, repetidas | 9,4 → 9,4 (+0,25) | 18 → 18 (−0,5) |
| set independente | 222,45 → 217,9 (+2,5) | 271 → 267 (−5,5) |

O ganho mais consistente foi a primeira leitura com sufixo no Chromium, em 23 dos 30 pares. Ainda há regressões pequenas nos IDs numéricos e nas gravações únicas do Firefox. No banco reutilizado houve variações maiores. No Chromium a mediana do setMany de chaves únicas passou de 402,3 para 429 ms. A máquina foi compartilhada com outras verificações durante parte dessa bateria. Os resultados não demonstram ganho universal.

Dados com banco novo em [Chromium](lab/results/fresh-chromium.json), [repetição no Chromium](lab/results/repeat-chromium.json), [Firefox](lab/results/fresh-firefox.json) e [repetição no Firefox](lab/results/repeat-firefox.json). A página do laboratório mostra a primeira série e a comparação com banco reutilizado em [Chromium](lab/results/engine-chromium.json), [Firefox](lab/results/engine-firefox.json) e [WebKit](lab/results/engine-webkit.json). Execute `node lab/audit.mjs` após a compilação para conferir os hashes e os 30 pares por motor.

## Comparação pública com outras bibliotecas

A [execução em Linux](https://github.com/jeeanribeiro/quarkstore/actions/runs/49308974450) mediu 1.000 registros de 512 caracteres por método, duas rodadas de aquecimento e 15 rodadas válidas. Cada célula mostra a mediana em milissegundos para gravar e depois para ler o conjunto inteiro. A validação dos dados ocorre após a leitura.

| Método | Chromium | Firefox | WebKit |
| --- | ---: | ---: | ---: |
| localForage | 341,5 / 59,5 | 293 / 96 | 310 / 49 |
| QuarkStore independente | 230,3 / 87,6 | 163 / 73 | 191 / 53 |
| QuarkStore agrupado | 74 / 15,9 | 69 / 12 | 44 / 9 |
| QuarkStore setMany / getMany | 75,1 / 15,5 | 63 / 7 | 43 / 7 |
| idb-keyval | 98,6 / 37,2 | 65 / 62 | 43 / 39 |
| Dexie | 82 / 32,7 | 67 / 59 | 45 / 46 |

Nas gravações independentes, os três motores registraram medianas menores para o QuarkStore do que para o localForage. Nas leituras independentes, o QuarkStore demorou mais no Chromium e no WebKit. O agrupamento optativo altera o isolamento de falhas. Em lote explícito, o tempo de gravação empatou com idb-keyval no WebKit.

Os [dados Linux](site/public/rc4/linux/results.csv) passaram nos dois critérios de tempo de gravação definidos em CONTRIBUTING.md. A [série no Windows](site/public/rc4/results.csv) inclui apenas 100 registros no WebKit e fica fora da aprovação da versão estável. Os arquivos JSON ao lado de cada CSV contêm todas as rodadas, versões, plataforma e o hash do mesmo código de benchmark.

## Entrega

Núcleo de 2.804 bytes em gzip, 120 bytes acima da RC3. Com a compatibilidade são 4.065 bytes. Zero dependências de execução. Tarball local instalado em consumidor isolado com verificação de ESM, CommonJS e TypeScript. Para abrir o site no ZIP, execute `node scripts/serve.mjs` na pasta QuarkStore extraída. Para instalar a biblioteca, copie o tarball para o aplicativo e execute `npm install ./quarkstore-idb-1.0.0-rc.4.tgz`.

O primeiro pacote local tinha SHA-256 `3976595cce48849e918369fc7b902b917930204768c66a42aa3ff1ab27b14a6e`. Na preparação para o código aberto mudaram o README e os metadados do pacote. A comparação dos arquivos confirmou que o JavaScript e as declarações TypeScript continuam idênticos. O guia de instalação oferece o SHA-256 calculado junto com o arquivo de cada compilação. A RC4 não foi publicada no npm. Safari em macOS, reinício real de dispositivos e pressão física de disco seguem sem validação.
