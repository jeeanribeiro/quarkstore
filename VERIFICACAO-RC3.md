# QuarkStore 1.0.0-rc.3

Verificação de 14/12/2026 em Windows x64. [Laboratório local](http://127.0.0.1:4173/pt/lab.html) · [Reprodução](lab/README.md) · [RC2 e Rust/Wasm](VERIFICACAO-RC2.md) · [RC1](VERIFICACAO-RC1.md)

## O que mudou

- A API, o formato dos dados e a durabilidade padrão do navegador continuam iguais. Cada `set` independente abre sua própria transação. A promessa aguarda a confirmação.
- A partir de 32 chaves, a leitura pode evitar a consulta adicional de chaves quando as extremidades sugerem IDs numéricos espaçados de largura fixa. Nas demais faixas, se a consulta encontrar uma chave alheia ao pedido, a instância pode guardar uma dessas chaves de até 128 caracteres. Até 31 consultas que ainda a excluam podem ir direto às leituras individuais. Para ler valores em bloco, a biblioteca sempre valida a faixa na transação atual. Uma mudança em outra aba pode afetar o custo da estratégia. Todos os valores são lidos do banco.
- Em `setMany` e sequências atômicas formadas apenas por `set`, gravações posteriores na mesma chave podem substituir gravações de números, booleanos, null, undefined e textos de até 65.536 unidades UTF-16. Essa otimização exige chaves externas e ausência de índices secundários. Objetos e valores potencialmente inválidos ainda passam pela clonagem do IndexedDB. Os observadores continuam recebendo as chaves originais após a confirmação.
- `deleteMany` elimina chaves repetidas. `update` e a gravação de Blob pela compatibilidade podem iniciar a confirmação assim que enviam a última operação.
- Nos testes, 1.000 atualizações de 100 chaves com valores simples exigiram 100 chamadas a `put` no lote. A contagem se refere à API do IndexedDB. O navegador administra as escritas em disco.

## Banco novo por rodada

Medianas de 15 rodadas em milissegundos, após dois aquecimentos. Cada célula mostra RC2 → RC3. Cada versão abre um contexto independente a cada rodada. A ordem alterna. São 1.000 operações por medição, com textos de 512 caracteres. As leituras selecionam metade dos 2.000 registros. Os cenários com repetição atualizam 100 chaves dez vezes cada.

| Operação | Chromium | Firefox |
| --- | ---: | ---: |
| Leitura esparsa, IDs numéricos | 36,5 → 35,5 | 72 → 70 |
| Sufixo de texto, primeira consulta | 36,5 → 36,1 | 72 → 74 |
| Sufixo de texto, consulta repetida | 34,9 → 33,9 | 73 → 74 |
| setMany, chaves únicas | 53 → 54,3 | 78 → 78 |
| set agrupado, chaves únicas | 64,2 → 68,3 | 84 → 84 |
| setMany, chaves repetidas | 89,2 → 7,2 | 85 → 10 |
| set agrupado, chaves repetidas | 111,3 → 8,5 | 94 → 16 |
| set independente ao fim da sequência | 183,4 → 199 | 238 → 239 |

As gravações independentes variaram com o histórico do banco. No [controle isolado do Chromium](lab/results/rc3/independent-chromium.json), 1.000 gravações independentes em banco vazio passaram de 188,9 para 185,5 ms. A mediana das razões entre rodadas pareadas foi 1,002×. Esses dados não estabelecem um ganho geral nessa operação. Os maiores ganhos foram nas atualizações repetidas dentro do mesmo lote atômico.

Dados brutos em [Chromium](lab/results/rc3/fresh-chromium.json) e [Firefox](lab/results/rc3/fresh-firefox.json).

## Banco reutilizado

Medianas em ms, com RC1 → RC2 → RC3. Nove rodadas de 1.000 operações no Chromium e Firefox e três de 100 no WebKit para Windows. A máquina estava em uso. A bateria usa outra distribuição de chaves e tamanhos e alterna as versões sobre o mesmo banco.

| Operação | Chromium | Firefox | WebKit Windows |
| --- | ---: | ---: | ---: |
| getMany, faixa densa | 24,6 → 8,9 → 9 | 89 → 13 → 13 | 1.515 → 17 → 16 |
| getMany, IDs numéricos intercalados | 19,9 → 22,1 → 19,8 | 86 → 90 → 88 | 1.518 → 1.516 → 1.516 |
| getMany, sufixo de texto | 19,4 → 21,8 → 19,5 | 87 → 92 → 92 | 1.517 → 1.516 → 1.521 |
| setMany, chaves únicas | 337 → 289,9 → 370,9 | 90 → 92 → 93 | 1.521 → 1.517 → 1.518 |
| set agrupado, chaves únicas | 803 → 781,7 → 812 | 101 → 92 → 96 | 1.517 → 1.519 → 1.519 |
| setMany, chaves repetidas | 1.681 → 1.648,6 → 257,9 | 101 → 96 → 11 | 1.521 → 1.513 → 151 |
| set agrupado, chaves repetidas | 1.007,8 → 1.118 → 53 | 98 → 102 → 18 | 1.517 → 1.516 → 151 |
| set independente | 2.253,3 → 2.241,9 → 2.117,8 | 590 → 310 → 311 | 1.573 → 47 → 49 |

A RC3 eliminou a consulta adicional no caso numérico testado e recuperou o tempo da RC1 no Chromium. O Firefox permaneceu 2 ms acima da RC1. Para chaves arbitrárias, a primeira consulta ainda pode pagar a verificação de faixa. Na bateria reutilizada, o tempo de setMany com chaves únicas cresceu durante as rodadas do Chromium nas três versões. A mediana da RC3 foi 28% maior que a da RC2. No teste com banco novo, a diferença foi de 2,5%. O custo das gravações únicas continua sendo uma limitação.

Dados brutos em [Chromium](lab/results/rc3/engine-chromium.json), [Firefox](lab/results/rc3/engine-firefox.json) e [WebKit](lab/results/rc3/engine-webkit.json).

## Verificação e entrega

- 28 testes de lógica e 33 de navegador. Cobertura de 99,01% das linhas e 96,63% das ramificações.
- Núcleo com 2.684 bytes em gzip, acréscimo de 444 bytes sobre a RC2. Núcleo com compatibilidade de 3.948 bytes. Zero dependências de execução. Pacote instalado em consumidor isolado e conferido como ESM, CommonJS e TypeScript.
- O ZIP inclui o site compilado. Execute `node scripts/serve.mjs` na pasta extraída. Para instalar o pacote, copie o tarball para o aplicativo e execute `npm install ./quarkstore-idb-1.0.0-rc.3.tgz`.
- SHA-256 do tarball local `be163dd4efda0ff66115c1378053f01674e6c313a5057ee016f61a0cbedecbde`.
- A RC3 não foi publicada no npm. Safari e celulares físicos continuam pendentes. Os testes no WebKit para Windows têm amostra menor e não permitem estimar o desempenho no Safari.
