# Migrar do localForage

O módulo de compatibilidade lê e grava diretamente na store IndexedDB existente. Para o driver suportado, os dados permanecem no lugar. Comece em uma cópia do perfil da aplicação.

## 1. Confira a aplicação original

```js
await old.ready()
if (old.driver() !== old.INDEXEDDB) throw new Error('Unsupported driver')
const { name, storeName, version } = old.config()
console.log({ name, storeName, version, count: await old.length() })
```

Anote os nomes efetivos, inclusive a normalização feita pelo `config`. Mantenha origem e partição de armazenamento iguais. Teste um backup que preserve binários. Para localStorage, WebSQL, drivers personalizados ou plugins, prepare exportação e importação separadas com a biblioteca original. Trocar o driver não move os dados.

## 2. Gere um teste de leitura

<Migration/>

## 3. Compare e faça a troca gradual

Feche abas antigas antes de atualizar o esquema. Rode o teste na aplicação. Compare contagens, chaves, ausências, valores representativos e conteúdo dos blobs. A opção `existingOnly` impede criação e permite gravações. Troque o import com uma flag de ativação e mantenha transações independentes no início. Retire `existingOnly` quando novas instalações precisarem criar o banco.

Para reverter, pause as gravações, feche a nova instância e restaure o import e a configuração originais. Verifique os dados antes de retomar. Reverter código mantém gravações já confirmadas. Restaure o backup testado se precisar recuperar dados.

## Compatibilidade

- `import localforage from 'quarkstore-idb/compat'` · `createInstance({ name, storeName, driver, version, existingOnly, batching, onBlocked })`
- Banco padrão `localforage`, store `keyvaluepairs`, driver `asyncStorage`. `config()`, `config(key)`, `config(options)` antes de usar, `ready`, `supports`, `driver` e `setDriver` somente para IndexedDB.
- `getItem`, `setItem`, `removeItem`, `clear`, `length`, `key`, `keys`, `iterate` · Promises e callbacks com erro no primeiro argumento. Valores ausentes e undefined voltam como null. Iteração começa em 1 e para no primeiro retorno diferente de undefined. Blobs legados codificados são decodificados.
- `dropInstance()` remove a store atual. `dropInstance({ name })` exclui um banco inteiro. `dropInstance({ name, storeName })` exclui só a store informada. São operações destrutivas. Nunca as use no teste de migração.
