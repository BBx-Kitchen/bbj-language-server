import type { IToken } from 'chevrotain';
import { CstNodeBuilder, LeafCstNodeImpl, type GrammarAST, type LeafCstNode } from 'langium';

/**
 * Langium takes the length of a token's text as the length of its node. A token split over a `:`
 * continuation line is longer in the document, by the line break and the `:`.
 */
export class BBjCstNodeBuilder extends CstNodeBuilder {

    override buildLeafNode(token: IToken, feature?: GrammarAST.AbstractElement): LeafCstNode {
        const node = super.buildLeafNode(token, feature);
        const length = token.endOffset! + 1 - token.startOffset;
        if (node instanceof LeafCstNodeImpl && node.length !== length) {
            node['_length'] = length;
        }
        return node;
    }
}
