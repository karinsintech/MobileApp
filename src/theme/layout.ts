import {createContext, useContext} from 'react';
import {useWindowDimensions} from 'react-native';

// iPad portrait is 744-834pt wide; phones are < 600.
export const TABLET_BREAKPOINT = 700;
// Upper cap for very wide screens (iPad landscape / Pro) so content stays readable.
export const MAX_CONTENT_WIDTH = 1200;

export function useIsTablet(): boolean {
  const {width} = useWindowDimensions();
  return width >= TABLET_BREAKPOINT;
}

/**
 * Width actually available to a card. Dashboard sets this when it lays cards out
 * in columns so width-based compact/narrow checks look at the column, not the screen.
 */
export const ColumnWidthContext = createContext<number | null>(null);

export function useColumnWidth(): number {
  const {width} = useWindowDimensions();
  const col = useContext(ColumnWidthContext);
  return col ?? width;
}
