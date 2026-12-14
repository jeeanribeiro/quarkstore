<script setup>
import { withBase } from 'vitepress'
</script>

# Laboratório de desempenho

Compare as três versões do núcleo com os mesmos dados sintéticos. A segunda parte mostra os experimentos de compressão e serialização da RC2. O pacote npm continua sem WebAssembly.

<Experiments/>

<a :href="withBase('/lab/engine.csv')" download>Banco reutilizado · CSV ↘</a> · <a :href="withBase('/lab/fresh.csv')" download>Banco novo · CSV ↘</a> · <a :href="withBase('/lab/codecs.csv')" download>Formatos e memória · CSV ↘</a>

## Como o núcleo funciona

Use `getMany(keys)` para listas ou `batching: "atomic"` para chamadas adjacentes. A partir de 32 chaves distintas, o QuarkStore pode verificar até N + 1 chaves no intervalo solicitado. Se todas as chaves encontradas foram pedidas, uma leitura em bloco traz os valores. O resultado volta à ordem de entrada, com undefined para chaves ausentes. Chaves repetidas continuam recebendo cópias independentes dos objetos.

A RC4 vai direto às leituras individuais quando os extremos da lista indicam uma sequência numérica espaçada, inclusive com sufixo comum como .json. Para outras chaves, cada instância pode lembrar uma chave curta que ficou entre as solicitadas. Se ela ainda estiver de fora, a consulta pode pular a verificação por até 31 vezes. Só uma verificação na transação atual autoriza a leitura em bloco. Uma previsão errada pode custar tempo. Os valores vêm sempre do banco.

Os testes alternam versões no mesmo banco. getSparse e getOpaque selecionam IDs pares em duas séries intercaladas, uma numérica e outra com sufixo de texto. A primeira consulta a uma faixa desconhecida pode custar uma verificação adicional durante o aquecimento.

getAuto e setAuto agrupam chamadas concorrentes. setIndependent usa uma transação por chave. Nos lotes com repetição, dez textos de 512 caracteres se sucedem em cada chave. O QuarkStore pode eliminar textos pequenos e outros valores primitivos sobrescritos na mesma transação. Isso exige uma store sem índices secundários e com chaves externas. Cada promessa aguarda a confirmação da transação.

Com o banco reutilizado, Chromium e Firefox usam 1.000 operações, dois aquecimentos e nove rodadas medidas. O WebKit para Windows usa 100 operações, um aquecimento e três rodadas. O resultado desse motor não prevê o desempenho do Safari.

No modo **Novo a cada rodada**, cada versão começa em um contexto de navegador isolado. A RC3 e a RC4 alternam a ordem em 15 rodadas depois de dois aquecimentos. A leitura pede 1.000 dos 2.000 textos de 512 caracteres. getOpaqueFirst mede a primeira consulta a uma faixa com sufixo de texto. getOpaqueWarm repete o pedido. Compare as versões dentro do mesmo modo, pois os dados e o histórico do banco mudam entre testes.

## O que o teste de formatos inclui

A medição começa com um objeto ou vetor de bytes e inclui serialização, conversões e cópias entre JS e Wasm, compressão opcional, gravação de um registro até a confirmação, leitura e reconstrução. Conferimos o conteúdo após o cronômetro. São cinco rodadas após aquecimento. Cada etapa tem a própria mediana. A soma delas pode diferir da mediana do tempo total. Com cinco amostras, p95 é o maior tempo observado.

O catálogo usa dados de produtos reproduzíveis. O caso binário usa bytes pseudoaleatórios de alta entropia. Os tamanhos vão de 1.000 a 10.000.000 bytes. Objetos nativos mantêm as regras da clonagem estruturada. Os métodos baseados em JSON cobrem o modelo de dados do teste. O protótipo MessagePack passa por JSON nas duas direções. Cada módulo Rust é compilado em separado. Zstd usa nível 1 e gzip vem do navegador.

## Memória e inicialização

O tamanho codificado é o número de bytes lógicos. Nos formatos Wasm ele inclui quatro bytes com o tamanho original. O navegador não informa o espaço físico ocupado por um objeto isolado. A coluna Wasm indica a capacidade da memória linear após o processamento. No Chromium, amostramos o heap JS depois de cada etapa e mostramos a mediana dos maiores aumentos sobre o início da rodada. A coleta de lixo pode ocultar alocações. A medição não representa o pico do processo. O traço indica dado indisponível ou inaplicável.

A inicialização é uma observação por módulo em um contexto novo. Separamos compilação, instanciação e o primeiro ciclo curto. O tempo de entrega local está no JSON e fica fora desses tempos. A resolução do relógio pode produzir zeros. Repita no dispositivo e com os dados da sua aplicação antes de escolher um formato.
