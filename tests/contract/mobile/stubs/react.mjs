// The SDK's React hooks and provider are not used by these tests.
export const createContext = (v) => ({ Provider: null, Consumer: null, _v: v });
export const useContext = () => null;
export const useEffect = () => {};
export const useState = (v) => [v, () => {}];
export default { createContext, useContext, useEffect, useState };
