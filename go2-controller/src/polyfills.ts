/**
 * Inicialização de baixo nível. Importe este arquivo ANTES de qualquer outro
 * código do app (feito em index.ts).
 */
import { getRandomBytes } from 'expo-crypto';
import { setRandomBytes } from './go2/crypto';

// Fonte de aleatoriedade segura do sistema para as chaves e o padding RSA.
setRandomBytes((length) => getRandomBytes(length));
