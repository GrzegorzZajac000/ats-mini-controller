// SerialService is now a thin re-export of the multi-transport
// ConnectionService facade. Existing imports
// (`import serialService from '@/services/SerialService'`) keep working
// for both USB Serial and Bluetooth LE links.
export { default } from './ConnectionService';
