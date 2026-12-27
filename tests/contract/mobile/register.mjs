import { register } from 'node:module';
import { XMLHttpRequest } from './xhr.mjs';

register('./loader.mjs', import.meta.url);
globalThis.XMLHttpRequest = XMLHttpRequest;
