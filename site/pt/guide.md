<script setup>
import { withBase } from 'vitepress'
</script>

# Introdução

O QuarkStore guarda valores compatíveis com clonagem estruturada sob chaves de texto no IndexedDB do navegador. Ele preserva os tipos nativos. Use para rascunhos, preferências e estado offline.

## Instale a versão candidata

<a :href="withBase('/quarkstore-idb-1.0.0-rc.4.tgz')" download>Baixe o pacote npm</a> e coloque o arquivo na pasta da aplicação. Confira o <a :href="withBase('/quarkstore-idb-1.0.0-rc.4.tgz.sha256')" download>hash SHA-256</a> antes de instalar. A distribuição desta versão candidata é direta até a publicação no npm.

```sh
npm install ./quarkstore-idb-1.0.0-rc.4.tgz
```

Em JavaScript, omita o tipo e use `createStore({ name: 'notebook' })`. Com TypeScript, valide chaves e valores antes de executar o app.

```ts
import { createStore } from 'quarkstore-idb'

type Notebook = { draft: string, edits: number }
const db = createStore<Notebook>({ name: 'notebook' })
await db.set('draft', 'Hello!')
await db.update('edits', n => (n ?? 0) + 1)
const [draft, edits] = await db.getMany(['draft', 'edits'])
console.log(draft, edits)
db.close()
```

No CommonJS use `require('quarkstore-idb')`. Para usar um script comum, sirva `dist/quarkstore.global.js` do pacote na sua origem e chame `QuarkStore.createStore()`. Os outros globais são QuarkStoreCompat, QuarkStoreCache, QuarkStoreSync e QuarkStoreDevtools nos arquivos `quarkstore.<módulo>.global.js`. Prefira módulos ao combinar recursos para compartilhar conexões.

## Escolha os limites da transação

Por padrão cada gravação é independente. Se um valor não aceitar clonagem, outra gravação ainda pode concluir. Para uma lista conhecida, use `setMany` quando precisar que todas sejam confirmadas juntas.

```js
import { createStore } from 'quarkstore-idb'
const db = createStore({ name: 'library' })
await db.setMany([['title', 'Orbits'], ['pages', 120]])
const batch = createStore({ name: 'library', batching: 'atomic' })
await Promise.all([batch.set('a', 1), batch.set('b', 2)])
batch.close()
db.close()
```

Com `atomic`, operações consecutivas de uma chave, na mesma instância e no mesmo modo, podem compartilhar uma transação até a microtarefa agendada. Leitura entre gravações, uso do mesmo banco por outra instância, lote explícito ou atualização interrompem o agrupamento. Uma falha cancela todas as gravações do grupo. Cada await sequencial abre outra transação. As promessas resolvem depois da confirmação pelo navegador. Isso não garante retenção permanente em disco.

### Quando uma chave se repete

Em `setMany` e em grupos atômicos de `set`, o último valor gravado em cada chave prevalece. Por exemplo, `await db.setMany([['n', 1], ['n', 2]])` deixa `n` com o valor 2. Em uma store simples, a RC3 pode pular a primeira gravação. Objetos continuam passando pela clonagem, inclusive quando serão sobrescritos. Uma falha de clonagem cancela todo o lote. Gravações independentes mantêm uma transação por chamada.

## Antes de usar em produção

- Requer IndexedDB e navegadores modernos com ES2020. Apenas a sincronização precisa de BroadcastChannel. Acesse o banco após hidratar a página ou em um worker. Importar o módulo não abre o banco.
- Trate falhas de cota, restrições de navegação privada e remoção dos dados da origem. Preserve o erro, ofereça nova tentativa após limpeza explícita e mantenha backup separado de dados críticos.
- Reserve `quarkstore-cache:` para os caches. Use stores dedicadas com chaves de texto externas aos valores. Scripts da mesma origem podem acessar os dados. Evite segredos.
- Já usa localForage? Siga o [guia de migração](./migration) antes de trocar.
