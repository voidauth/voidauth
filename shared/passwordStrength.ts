import { ZxcvbnFactory, type OptionsType, type Score } from '@zxcvbn-ts/core'
export type { Score } from '@zxcvbn-ts/core'
import * as zxcvbnCommonPackage from '@zxcvbn-ts/language-common'
import * as zxcvbnEnPackage from '@zxcvbn-ts/language-en'

const options = {
  // recommended
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
  // recommended
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
  // recommended
  useLevenshteinDistance: true,
} satisfies OptionsType

const zxcvbn = new ZxcvbnFactory(options)

export const passwordStrength = (password: string): Score => zxcvbn.check(password).score
