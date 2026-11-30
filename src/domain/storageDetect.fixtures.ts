/**
 * Real detector output (OWL-ViT, scores >= 0.2, boxes rounded) for three cluttered room
 * photos from Wikimedia Commons, used to test the filtering rules against the kind of
 * noise a real room produces. Format: [label without article, score, x0, y0, x1, y1].
 */
export type Row = [string, number, number, number, number, number];

/** Period bedroom: wardrobe, chest of drawers with a mirror on it, bedside cabinet, bed, rug. */
export const WARDROBE_BEDROOM: Row[] = [
  ['chest of drawers', 0.71, 0.72, 0.42, 0.93, 0.79], ['mirror', 0.62, 0.79, 0.1, 0.95, 0.34], ['bed', 0.54, 0.13, 0.36, 0.61, 1.03],
  ['drawer unit', 0.53, 0.73, 0.58, 0.91, 0.76], ['drawer unit', 0.51, 0.73, 0.52, 0.91, 0.65], ['wardrobe', 0.46, 0.54, 0.03, 0.73, 0.65],
  ['cabinet', 0.44, 0.72, 0.42, 0.93, 0.79], ['cupboard', 0.43, 0.72, 0.42, 0.93, 0.79], ['drawer unit', 0.41, 0.73, 0.62, 0.9, 0.76],
  ['rug', 0.4, -0.01, 0.72, 0.96, 1], ['door', 0.37, 0.54, 0.03, 0.73, 0.65], ['drawer unit', 0.37, 0.72, 0.42, 0.93, 0.79],
  ['cabinet', 0.35, 0.79, 0.08, 0.96, 0.42], ['table', 0.35, 0.72, 0.42, 0.93, 0.79], ['drawer unit', 0.34, 0.72, 0.59, 0.91, 0.76],
  ['drawer unit', 0.33, 0.72, 0.44, 0.92, 0.56], ['armchair', 0.33, 0.13, 0.36, 0.61, 1.03], ['cupboard', 0.32, 0.79, 0.08, 0.96, 0.42],
  ['desk', 0.31, 0.72, 0.42, 0.93, 0.79], ['cabinet', 0.3, 0.54, 0.03, 0.73, 0.65], ['radiator', 0.3, 0.33, 0.49, 0.69, 0.99],
  ['cupboard', 0.29, 0.54, 0.03, 0.73, 0.65], ['blanket', 0.29, 0.17, 0.51, 0.41, 0.68], ['chair', 0.27, 0.13, 0.36, 0.61, 1.03],
  ['mirror', 0.27, 0.79, 0.08, 0.96, 0.42], ['wall', 0.27, 0.01, 0, 0.56, 0.82], ['chest of drawers', 0.27, 0.08, 0.43, 0.19, 0.77],
  ['blanket', 0.26, 0.19, 0.49, 0.61, 0.99], ['cupboard', 0.25, 0.65, 0.04, 0.98, 0.8], ['stool', 0.25, 0.33, 0.49, 0.69, 0.99],
  ['plant', 0.25, 0, 0.41, 0.11, 0.82], ['cabinet', 0.25, 0.08, 0.43, 0.19, 0.77], ['shelving unit', 0.25, 0.72, 0.42, 0.93, 0.79],
  ['chest of drawers', 0.25, 0.08, 0.44, 0.18, 0.79], ['wardrobe', 0.24, 0.79, 0.08, 0.96, 0.42], ['chest of drawers', 0.24, 0.73, 0.58, 0.91, 0.76],
  ['refrigerator', 0.24, 0.65, 0.04, 0.98, 0.8], ['bed', 0.24, -0.02, 0.29, 0.94, 1], ['shelf', 0.24, 0.72, 0.42, 0.93, 0.79],
  ['bed', 0.23, 0.17, 0.38, 0.48, 0.65], ['chest of drawers', 0.23, 0.72, 0.44, 0.92, 0.56], ['wardrobe', 0.22, 0.65, 0.04, 0.98, 0.8],
  ['rug', 0.21, 0.59, 0.77, 0.96, 1], ['drawer unit', 0.21, 0.08, 0.44, 0.18, 0.79], ['wardrobe', 0.2, 0.72, 0.42, 0.93, 0.79],
  ['cupboard', 0.2, 0.53, 0.01, 0.72, 0.64], ['shelving unit', 0.2, 0.65, 0.04, 0.98, 0.8],
];

/** Workbench with a bank of three drawers, a bench grinder, timber and tools. */
export const WORKSHOP_BENCH: Row[] = [
  ['drawer unit', 0.54, 0.63, 0.6, 0.95, 0.8], ['drawer unit', 0.52, 0.63, 0.56, 0.96, 0.75], ['drawer unit', 0.51, 0.63, 0.75, 0.91, 0.92],
  ['drawer unit', 0.5, 0.61, 0.58, 0.95, 0.98], ['drawer unit', 0.49, 0.63, 0.64, 0.92, 0.81], ['chest of drawers', 0.45, 0.22, 0.47, 0.99, 1],
  ['table', 0.39, 0.22, 0.47, 0.99, 1], ['chest of drawers', 0.34, 0.61, 0.58, 0.95, 0.98], ['drawer unit', 0.33, 0.62, 0.76, 0.93, 0.99],
  ['drawer unit', 0.31, 0.28, 0.52, 0.98, 0.98], ['drawer unit', 0.3, 0.64, 0.54, 0.97, 0.68], ['drawer unit', 0.3, 0.22, 0.47, 0.99, 1],
  ['drawer unit', 0.3, 0.65, 0.62, 0.93, 0.75], ['desk', 0.27, 0.22, 0.47, 0.99, 1], ['drawer unit', 0.25, 0.61, 0.73, 0.93, 0.93],
  ['radiator', 0.23, 0.22, 0.47, 0.99, 1], ['drawer unit', 0.23, 0.66, 0.81, 0.84, 0.93], ['stool', 0.22, 0.22, 0.47, 0.99, 1],
  ['cardboard box', 0.22, 0.45, 0.38, 0.82, 0.58], ['drawer unit', 0.22, 0.65, 0.57, 0.94, 0.69], ['chest of drawers', 0.22, 0.28, 0.52, 0.98, 0.98],
  ['drawer unit', 0.21, 0.62, 0.58, 0.94, 0.74], ['radiator', 0.21, 0.45, 0.38, 0.82, 0.58], ['desk', 0.2, -0.01, 0.48, 0.98, 1.01],
];

/** Messy bedroom: a dresser in the foreground, a bookcase behind the bed, a door, clothes, bags, a rug. */
export const MESSY_BEDROOM: Row[] = [
  ['rug', 0.67, 0.48, 0.62, 0.93, 0.95], ['bed', 0.51, 0.05, 0.15, 0.75, 0.62], ['table', 0.41, 0.08, 0.46, 0.47, 0.97],
  ['shelf', 0.38, 0.45, 0.09, 0.69, 0.27], ['bag', 0.35, 0.39, 0.7, 0.57, 0.92], ['cabinet', 0.3, 0.45, 0.09, 0.69, 0.27],
  ['chest of drawers', 0.3, 0.45, 0.09, 0.69, 0.27], ['the floor', 0.3, 0.11, 0.41, 1.01, 1], ['pile of clothes', 0.3, 0.32, 0.18, 0.7, 0.35],
  ['shelving unit', 0.3, 0.45, 0.09, 0.69, 0.27], ['cupboard', 0.27, 0.45, 0.09, 0.69, 0.27], ['pillow', 0.26, 0.05, 0.18, 0.28, 0.39],
  ['bag', 0.26, 0.16, 0.75, 0.38, 0.89], ['pillow', 0.26, 0.09, 0.14, 0.31, 0.39], ['bookshelf', 0.25, 0.45, 0.09, 0.69, 0.27],
  ['drawer unit', 0.25, 0.09, 0.47, 0.48, 0.8], ['blanket', 0.25, 0.48, 0.62, 0.93, 0.95], ['wall', 0.24, 0.57, -0.01, 1, 0.56],
  ['chest of drawers', 0.24, 0.08, 0.46, 0.47, 0.97], ['mirror', 0.23, 0.39, 0, 0.57, 0.19], ['chest of drawers', 0.23, 0.09, 0.47, 0.48, 0.8],
  ['drawer unit', 0.23, 0.12, 0.72, 0.5, 1], ['stool', 0.23, 0.86, 0.34, 1, 0.6], ['chest of drawers', 0.22, 0.53, 0.1, 0.68, 0.26],
  ['table', 0.22, 0.45, 0.09, 0.69, 0.27], ['shelf', 0.21, 0.53, 0.1, 0.68, 0.26], ['desk', 0.2, 0.08, 0.46, 0.47, 0.97],
  ['wardrobe', 0.2, 0.23, 0, 0.36, 0.24], ['blanket', 0.2, 0.05, 0.19, 0.74, 0.51], ['cabinet', 0.2, 0.53, 0.1, 0.68, 0.26],
  ['shelf', 0.2, 0.08, 0.46, 0.47, 0.97], ['drawer unit', 0.19, 0.1, 0.53, 0.45, 0.8], ['cabinet', 0.19, 0.23, 0, 0.36, 0.24],
  ['table', 0.19, 0.86, 0.34, 1, 0.6], ['wardrobe', 0.17, 0.91, 0.43, 1, 0.82], ['refrigerator', 0.15, 0, 0, 0.13, 0.99],
  ['refrigerator', 0.15, 0.39, 0, 0.57, 0.19], ['cupboard', 0.15, 0.23, 0, 0.36, 0.24],
];
