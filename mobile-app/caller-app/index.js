import { registerRootComponent } from 'expo';

import App from './App';
import { quietTouchWarnings } from './src/utils/quietTouchWarnings';

// Chạy TRƯỚC khi App render: chặn rác cảnh báo chạm của react-native-maps,
// để log Metro còn chỗ cho lỗi thật. Xem ghi chú trong file đó.
quietTouchWarnings();

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
