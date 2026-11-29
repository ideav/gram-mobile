import { StatusBar, Linking } from 'react-native';
import {
  SafeAreaProvider,
} from 'react-native-safe-area-context';
import APP_LINK, { APP_DOMAINS } from './src/config/Links';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { NavigationContainer } from '@react-navigation/native';
import ViewScreen from './src/screens/View/ViewScreen';

// Полный URL последней deep link: getStateFromPath получает путь без хоста,
// поэтому origin восстанавливается из этого поля (issue #11 — второй домен).
let lastLinkUrl = null;

const linking = {
  prefixes: APP_DOMAINS.map((host) => `https://${host}`),
  config: {
    screens: {
      View: {
        path: '*',
      }
    },
  },
  getInitialURL: async () => {
    lastLinkUrl = await Linking.getInitialURL();
    return lastLinkUrl;
  },
  subscribe: (listener) => {
    const sub = Linking.addEventListener('url', ({ url }) => {
      lastLinkUrl = url;
      listener(url);
    });
    return () => sub.remove();
  },
  getStateFromPath: (path) => {
    const m = lastLinkUrl?.match(/^https?:\/\/[^/]+/);
    const origin = m ? m[0] : APP_LINK;
    return {
      routes: [
        {
          name: 'View',
          params: { initialUrl: origin + path },
        },
      ],
    }
  }
}

function App() {
  // const isDarkMode = useColorScheme() === 'dark';
  const isDarkMode = false;

  const Stack = createNativeStackNavigator();

  return (
    <SafeAreaProvider>
      <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />
      <NavigationContainer linking={linking}>
        <Stack.Navigator
          screenOptions={{ headerShown: false }}
          initialRouteName='View'
        >
          <Stack.Screen name="View" component={ViewScreen} initialParams={{ initialUrl: null }} />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}

export default App;
