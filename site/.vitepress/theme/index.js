import DefaultTheme from 'vitepress/theme-without-fonts'
import '@fontsource-variable/manrope/index.css'
import '@fontsource-variable/jetbrains-mono/index.css'
import './style.css'
import Landing from './Landing.vue'
import Lab from './Lab.vue'
import Migration from './Migration.vue'
import Results from './Results.vue'
import Experiments from './Experiments.vue'
export default {
  ...DefaultTheme,
  enhanceApp({ app, router }) {
    for (const [name, c] of Object.entries({ Landing, Lab, Migration, Results, Experiments }))
      app.component(name, c)
    // The sample apps are pages of their own. The router only knows the documentation.
    router.onBeforeRouteChange = (to) => {
      const sample = /^[^?#]*\/studio\/[\w-]+/.exec(to)
      if (!sample) return
      location.href = sample[0] + '.html'
      return false
    }
  },
}
