// Capacitor runtime + plugins, bundled for the Android app. Loaded only when running natively.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { StatusBar, Style } from '@capacitor/status-bar';
import { LocalNotifications } from '@capacitor/local-notifications';
import { SocialLogin } from '@capgo/capacitor-social-login';
import { Clipboard } from '@capacitor/clipboard';

// Custom native plugin (android/app/src/main/java/com/warps/note/WarpsNativePlugin.java):
// ML Kit on-device OCR (Korean+Latin), ML Kit Digital Ink handwriting recognition, share-intent intake.
const WarpsNative = registerPlugin('WarpsNative');

export { Capacitor, App, Browser, Filesystem, Directory, Encoding, Share, StatusBar, Style, LocalNotifications, SocialLogin, WarpsNative, Clipboard };
