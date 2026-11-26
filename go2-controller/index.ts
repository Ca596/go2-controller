// A inicialização de baixo nível precisa vir antes de qualquer outro código do app.
import './src/polyfills';

import { registerRootComponent } from 'expo';
import App from './App';

registerRootComponent(App);
