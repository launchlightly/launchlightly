// Just enough of react-native for the SDK's client code to load under Node.
const listeners = new Set();
export const AppState = {
  currentState: 'active',
  addEventListener(_type, fn) { listeners.add(fn); return { remove: () => listeners.delete(fn) }; },
};
export const Platform = { OS: 'android', Version: 34, constants: { Model: 'Contract test', Manufacturer: 'LaunchLightly' }, select: (o) => o.android ?? o.default };
export const NativeModules = { I18nManager: { localeIdentifier: 'en_US' } };
export default { AppState, Platform, NativeModules };
