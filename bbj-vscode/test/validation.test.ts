/******************************************************************************
 * Copyright 2022 TypeFox GmbH
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 ******************************************************************************/

import { AstNode, AstUtils, EmptyFileSystem, LangiumDocument } from 'langium';
import { beforeAll, describe, expect, test } from 'vitest';
import { Diagnostic } from 'vscode-languageserver';

import { expectError, expectNoIssues, expectWarning, validationHelper } from 'langium/test';
import { createBBjTestServices } from './bbj-test-module.js';
import { Program, isBinaryExpression, isDefFunction, isEraseStatement, isInitFileStatement, isKeyedFileStatement, isKeywordStatement, isSymbolicLabelRef, isMemberCall, isLabelDecl } from '../src/language/generated/ast.js';
import { findByIndex, findFirst, initializeWorkspace } from './test-helper.js';

describe('BBj validation', async () => {
    const services = createBBjTestServices(EmptyFileSystem);
    let validate: ReturnType<typeof validationHelper<Program>>;

    beforeAll(async () => {
        await initializeWorkspace(services.shared);
        validate = validationHelper<Program>(services.BBj);
    });

    test('Symbolic link reference starts with', async () => {
        const validationResult = await validate(`
        class public List
        classend
        let map = new List(err=*next)
        
        `);

        expectNoIssues(validationResult, {
            node: findFirst(validationResult.document, isBinaryExpression),
            property: 'right'
        });

    });

    test('Open statement valid options', async () => {
        const validationResult = await validate(`
        OPEN (unt,mode="12",tim=12)"path/"+"html.png"
        OPEN (unt,mode="12")"path/"+"html.png"
        OPEN (unt,tim=12)"path/"+"html.png"
        OPEN (unt)"path/"+"html.png"
        `);

        expectNoIssues(validationResult);

    });

    test('KeyedFile statement valid options', async () => {
        const validationResult = await validate(`
        MKEYED "MYFILE",10,80,1000,MODE="somemode"
        `);
        expectNoIssues(validationResult);

    });

    test('VKEYED and XKEYED take MODE too, in any case and before or after ERR (bbjcpl accepts them)', async () => {
        const validationResult = await validate(`
        VKEYED "MYFILE",10,80,1000,MODE="somemode"
        XKEYED "MYFILE",10,80,1000,MODE="somemode"
        mkeyed "MYFILE",10,80,1000,mode="somemode"
        xkeyed "MYFILE",10,80,1000,mode="somemode",err=*next
        MKEYED "MYFILE",10,80,1000,ERR=*next,MODE="somemode"
        `);
        expect(validationResult.document.parseResult.parserErrors).toHaveLength(0);
        expectNoIssues(validationResult);
    });

    test('NEVAL and SEVAL take a default value (bbjcpl accepts it), but no third argument', async () => {
        expectNoIssues(await validate(`
        x=neval("1/0",0)
        y$=seval("x$(10,10)","")
        z=neval("1/0",0,err=*next)
        `));
        const tooMany = await validate(`
        x=neval("1",0,1)
        `);
        expect(tooMany.diagnostics.map(d => d.message)).toEqual([expect.stringContaining("'NEVAL()' accepts at most 2 arguments")]);
    });

    test('CISAM and JKEYED do not take MODE (bbjcpl rejects it)', async () => {
        const validationResult = await validate(`
        CISAM "MYFILE",10,80,1000,MODE="somemode"
        JKEYED "MYFILE",10,80,1000,MODE="somemode"
        `);
        for (const index of [0, 1]) {
            expectError(validationResult, 'MODE option only supported in MKEYED, VKEYED and XKEYED Verbs.', {
                node: findByIndex(validationResult.document, isKeyedFileStatement, index),
                property: 'mode'
            });
        }
    });

    test('Labels followed by code', async () => {
        const validationResult = await validate(`
        seterr stderr
        setesc stdesc

        goto byebye

        stdesc: REM standard escape routine
        stderr: REM standard error routine

        byebye: bye
        `);

        expectNoIssues(validationResult);
    });

    test('No newline line validation on parse error', async () => {
        const validationResult = await validate(`
        class public String
        classend
        x = 4
        x = [
        declare String p_color declare String foo
        `);
        // only the parse error should be reported, not the "This line needs to be wrapped by line breaks."
        expect(validationResult.diagnostics).toHaveLength(1);
        expect(validationResult.diagnostics[0].data.code).toBe('parsing-error');
    });
    /* FIXME
    test('No newline line validation after :', async () => {
        const validationResult = await validate(`
        IF 4 <> 3 THEN 
        : PRINT "s"; REM "Test" 
        `);
        expectNoIssues(validationResult);
    });
    */
    test('OPEN verb: No error when using err', async () => {
        const validationResult = await validate(`
        ch = 1
        file$ = "test"
        open (ch,err=filenotfund)file$
        filenotfund:
        `);
        expectNoIssues(validationResult);
    });
    test('Seterr with line number', async () => {
        const validationResult = await validate(`
        seterr 0
        `);
        expectNoIssues(validationResult);
    });

    test('Check INITFILE validation', async () => {
        const validationResult = await validate(`
        INITFILE "TEST",mod=""
        INITFILE "TEST",error=errorCase
        INITFILE "TEST",time=8
        errorCase:
        `);
        expectError(validationResult, 'INITFILE verb can have following options: mode, tim, err. Found: mod.', {
            node: findByIndex(validationResult.document, isInitFileStatement, 0),
            property: 'options'
        });
        expectError(validationResult, 'INITFILE verb can have following options: mode, tim, err. Found: error.', {
            node: findByIndex(validationResult.document, isInitFileStatement, 1),
            property: 'options'
        });
        expectError(validationResult, 'INITFILE verb can have following options: mode, tim, err. Found: time.', {
            node: findByIndex(validationResult.document, isInitFileStatement, 2),
            property: 'options'
        });
    });

    test('Check ERASE validation', async () => {
        const validationResult = await validate(`
        ERASE "TEST",mod=""
        ERASE "TEST",error=errorCase
        ERASE "TEST",time=123
        errorCase:
        `);
        expectError(validationResult, 'ERASE verb can have following options: mode, tim, err. Found: mod.', {
            node: findByIndex(validationResult.document, isEraseStatement, 0),
            property: 'items'
        });
        expectError(validationResult, 'ERASE verb can have following options: mode, tim, err. Found: error.', {
            node: findByIndex(validationResult.document, isEraseStatement, 1),
            property: 'items'
        });
        expectError(validationResult, 'ERASE verb can have following options: mode, tim, err. Found: time.', {
            node: findByIndex(validationResult.document, isEraseStatement, 2),
            property: 'items'
        });
    });
    test('Check ERASE expression/option validation', async () => {
        const validationResult = await validate(`
        ERASE "TEST",mode="","not an option"
        `);
        expectError(validationResult, 'Invalid option. Expecting {,MODE=string}{,TIM=int}{,ERR=lineref}.', {
            node: findByIndex(validationResult.document, isEraseStatement, 0)?.items[2]
        });
       
    });

    test('Link a function call', async () => {
        const validationResult = await validate(`
            let fp = FPT(1)
        `);
        expectNoIssues(validationResult);
    });

    test('Line breaks RETURN', async () => {
        const validationResult = await validate(`
        DEF FNGCF(X,Y)
            IF FPT(X)<>0 OR FPT(Y)<>0 THEN FNERR 41
            WHILE X<>0
                LET TEMP=X, X=MOD(Y,X), Y=TEMP
            WEND
            RETURN Y
        FNEND
        `);
        expectNoIssues(validationResult);
    });

    test('DEF RETURN needs a return value', async () => {
        const validationResult = await validate(`
        DEF FNGCF(X,Y)
            IF FPT(X)<>0 OR FPT(Y)<>0 THEN FNERR 41
            WHILE X<>0
                LET TEMP=X, X=MOD(Y,X), Y=TEMP
            WEND
            REM expect warning here
            RETURN
        FNEND
        `);
        const keywordStatement  = findFirst(validationResult.document, isKeywordStatement, true);
        expect(keywordStatement).toBeDefined();
        expectWarning(validationResult, 'RETURN statement inside a DEF function must have a return value.', {
            node: keywordStatement
        });
    });

    test('Single-line DEF FN inside class method has no line-break errors (#226)', async () => {
        // Regression for #226: single-line `DEF FN(...)=expr` inside a method must be parsed
        // as a DefFunction. Because the DEF keyword is also in the ID category, the parser used
        // to prefer the `Statement` alternative and split the line into `def` + `FNSquare(X)=X*X`,
        // producing spurious line-break errors. The method-body rule now tries DefFunction first.
        const validationResult = await validate(`
            class public MathHelper
                method public doMath()
                    DEF FNSquare(X)=X*X
                    LET Y=FNSquare(5)
                    PRINT Y
                methodend
            classend
        `);
        // The single-line DEF FN must actually be parsed as a DefFunction node...
        expect(findFirst(validationResult.document, isDefFunction, true)).toBeDefined();
        // ...and produce no line-break errors.
        const lineBreakErrors = validationResult.diagnostics.filter(d => Diagnostic.getMessageString(d).includes('line break'));
        expect(lineBreakErrors.map(d => d.message)).toEqual([]);
    });

    test('Single-line DEF FN with nested call inside class method (#226)', async () => {
        // The exact reproducer from issue #226.
        const validationResult = await validate(`
            class public BBDialog
                method public void get_active_func(BBjNamespaceEvent pEvent!)
                    def fnstr_pos(tmp0$,tmp1$,tmp0)=int((pos(tmp0$=tmp1$,tmp0)+tmp0-1)/tmp0)
                methodend
            classend
        `);
        expect(findFirst(validationResult.document, isDefFunction, true)).toBeDefined();
        const lineBreakErrors = validationResult.diagnostics.filter(d => Diagnostic.getMessageString(d).includes('line break'));
        expect(lineBreakErrors.map(d => d.message)).toEqual([]);
    });

    test('Multi-line DEF FN inside class method still works', async () => {
        const validationResult = await validate(`
        class public MathHelper
            method public calculate()
                DEF FNGCF(X,Y)
                    IF FPT(X)<>0 OR FPT(Y)<>0 THEN FNERR 41
                    WHILE X<>0
                        LET T=MOD(Y,X),Y=X,X=T
                    WEND
                    RETURN Y
                FNEND
                LET A=FNGCF(9,6)
            methodend
        classend
        `);
        expectNoIssues(validationResult);
    });

    test('Program-scope single-line DEF FN continues working', async () => {
        const validationResult = await validate(`
        DEF FNDouble(X)=X*2
        LET Y=FNDouble(3)
        `);
        expectNoIssues(validationResult);
    });

    test('Call instance members with different access levels', async () => {
        const validationResult = await validate(`
            class public Test
                field private String fieldPrivate
                field protected String fieldProtected
                field public String fieldPublic

                method private doPrivately()
                methodend

                method protected doProtected()
                methodend

                method public doPublic()
                    #this!.doPrivately()               ; REM no error
                methodend
            classend

            class public TestDX extends Test 
                method public doNew()
                    #this!.doProtected()               ; REM no error
                    #this!.doPrivately()               ; REM error
                    let local1 = #this!.fieldProtected ; REM no error
                    let local2 = #this!.fieldPrivate   ; REM error
                methodend
            classend

            t! = new Test()
            t!.doPrivately()                           ; REM error
            t!.doProtected()                           ; REM error
            t!.doPublic()                              ; REM no error
            let global1 = t!.fieldPrivate              ; REM error
            let global2 = t!.fieldProtected            ; REM error
            let global3 = t!.fieldPublic               ; REM no error
        `);
        const memberCalls  = AstUtils.streamAllContents(validationResult.document.parseResult.value).filter(isMemberCall).toArray();
        expect(memberCalls).toHaveLength(11);
        expectError(validationResult, /The member 'doPrivately' from the type 'Test'.*is not visible/, {
            node: memberCalls[2],
            property: 'member'
        });
        expectError(validationResult, /The member 'fieldPrivate' from the type 'Test'.*is not visible/, {
            node: memberCalls[4],
            property: 'member'
        });
        expectError(validationResult, /The member 'doPrivately' from the type 'Test'.*is not visible/, {
            node: memberCalls[5],
            property: 'member'
        });
        expectError(validationResult, /The member 'doProtected' from the type 'Test'.*is not visible/, {
            node: memberCalls[6],
            property: 'member'
        });
        expectError(validationResult, /The member 'fieldPrivate' from the type 'Test'.*is not visible/, {
            node: memberCalls[8],
            property: 'member'
        });
        expectError(validationResult, /The member 'fieldProtected' from the type 'Test'.*is not visible/, {
            node: memberCalls[9],
            property: 'member'
        });
    });

    test('Call static members with different access levels', async () => {
        const validationResult = await validate(`
            class public Test
                field private static String fieldPrivate
                field protected static String fieldProtected
                field public static String fieldPublic

                method private static doPrivately()
                methodend

                method protected static doProtected()
                methodend

                method public static doPublic()
                    #this!.doPrivately()             ; REM no error
                methodend
            classend

            class public TestDX extends Test 
                method public doNew()
                    Test.doProtected()               ; REM no error
                    Test.doPrivately()               ; REM error
                    let local1 = Test.fieldProtected ; REM no error
                    let local2 = Test.fieldPrivate   ; REM error
                methodend
            classend

            Test.doPrivately()                       ; REM error
            Test.doProtected()                       ; REM error
            Test.doPublic()                          ; REM no error
            let global1 = Test.fieldPrivate          ; REM error
            let global2 = Test.fieldProtected        ; REM error
            let global3 = Test.fieldPublic           ; REM no error
        `);
        const memberCalls  = AstUtils.streamAllContents(validationResult.document.parseResult.value).filter(isMemberCall).toArray();
        expect(memberCalls).toHaveLength(11);
        expectError(validationResult, /The member 'doPrivately' from the type 'Test'.*is not visible/, {
            node: memberCalls[2],
            property: 'member'
        });
        expectError(validationResult, /The member 'fieldPrivate' from the type 'Test'.*is not visible/, {
            node: memberCalls[4],
            property: 'member'
        });
        expectError(validationResult, /The member 'doPrivately' from the type 'Test'.*is not visible/, {
            node: memberCalls[5],
            property: 'member'
        });
        expectError(validationResult, /The member 'doProtected' from the type 'Test'.*is not visible/, {
            node: memberCalls[6],
            property: 'member'
        });
        expectError(validationResult, /The member 'fieldPrivate' from the type 'Test'.*is not visible/, {
            node: memberCalls[8],
            property: 'member'
        });
        expectError(validationResult, /The member 'fieldProtected' from the type 'Test'.*is not visible/, {
            node: memberCalls[9],
            property: 'member'
        });
	});

    test('IF statement one line', async () => {
        const validationResult = await validate(`
        value = -1
        if value = 0 then value = 1 else value = 2
        IF value=0 THEN value=3 ELSE value=4 FI; PRINT value
        IF value=0 THEN value=5 ELSE value=6 FI; PRINT value; IF value=7 THEN value=8; PRINT value
        value = 0; if value<>0 then value = 9
        value = 0; if value<>0 then value = 9 fi
        value = 0; if value<>0 then value = 9 else value = 4
        value = 0; if value<>0 then value = 9 else value = 4 fi
        `);
        expectNoIssues(validationResult);
    });

    test('ELSE after semicolon on single line does not require a new line', async () => {
        // Issue #388: `if (cond) stmt; else if (cond) stmt` (no THEN keyword, chained via `;`)
        // wrongly reported "This statement needs to start in a new line" for `else` and the
        // following `if`, because previousStatement() could not traverse a CompoundStatement.
        // The `else` lives in the `red = 0; else` CompoundStatement; resolving its line-break
        // mask must walk back through the compound's first element (`red = 0`) and out to the
        // leading `if (red < 0)` on the same line.
        const validationResult = await validate(`
        red = -8
        if (red < 0) red = 0; else if (red > 255) red = 255
        `);
        expectNoIssues(validationResult);
    });

    test('ELSE as a later element of a multi-statement compound walks back to the leading IF', async () => {
        // Issue #388, deeper case: here `else` is the 3rd element of the compound
        // `red = 0; red = 1; else`. Resolving it exercises previousStatement() twice through
        // non-first elements (index > 0 branch) AND once through the first element (`red = 0`,
        // index === 0 branch that recurses out of the compound) before reaching the governing
        // `if (red < 0)`. All of them must be reachable or the false "new line" errors return.
        const validationResult = await validate(`
        red = -8
        if (red < 0) red = 0; red = 1; else if (red > 255) red = 255
        `);
        expectNoIssues(validationResult);
    });

    test('Compound statement at program start does not crash the backward walk', async () => {
        // Guards the termination case: a compound (`red = 0; red = 1`) that is itself the first
        // statement in the program. Walking back from its first element must resolve to
        // `undefined` (nothing precedes it) rather than looping or throwing.
        const validationResult = await validate(`
        red = 0; red = 1
        `);
        expectNoIssues(validationResult);
    });

    test('Single-line IF ... FI followed by `;`-chained statement is accepted', async () => {
        // `fi` becomes the last element of a compound wrapping the single-line IF, and the
        // trailing `print x` is chained after it. The governing `if x then` sits on the same
        // line, so no line-break error should be raised for `fi`.
        const validationResult = await validate(`
        x = 0
        if x then x = 1 fi; print x
        `);
        expectNoIssues(validationResult);
    });

    test('ELSE with no governing IF on the line is still flagged', async () => {
        // Negative guard: the fix must not over-suppress. With no `if` preceding `else` on the
        // same line, the backward walk terminates without finding one, so `else` (and the
        // trailing statement) must still get "new line" / "line break" diagnostics.
        const validationResult = await validate(`
        red = 0; else red = 1
        `);
        const lineBreakErrors = validationResult.diagnostics.filter(d => /new line|line break/.test(Diagnostic.getMessageString(d)));
        expect(lineBreakErrors.length).toBeGreaterThan(0);
    });

    test('ENDIF with no governing IF on the line is still flagged', async () => {
        // Negative guard, endif variant: `fi` chained after `red = 0` with no matching `if`
        // must still be reported as needing to start on a new line.
        const validationResult = await validate(`
        red = 0; fi
        `);
        const lineBreakErrors = validationResult.diagnostics.filter(d => /new line|line break/.test(Diagnostic.getMessageString(d)));
        expect(lineBreakErrors.length).toBeGreaterThan(0);
    });

    test('IF as last child of a compound statement', async () => {
        const validationResult = await validate(`
        debug = 1
        PRINT "Foo"; if debug then
        PRINT "top_rs_row=",3
        `);
        // missing statement after `if debug then``
        expect(validationResult.diagnostics).toHaveLength(1);
    });

    test('IF after IF single line', async () => {
        // Issue #210
        const validationResult = await validate(`
            a = 4
            if a = "" then if a > 0 then exit else return
        `);
       expectNoIssues(validationResult);
    });

    test('IF single line function container', async () => {
        // Issue #209
        const validationResult = await validate(`
        class public Test
            method public doTest()
                appName! = 2; if appName! = "" then appName! = "default"
            methodend
        classend
        DEF defFunc()
            appName! = 2; if appName! = "" then appName! = "default"
        FNEND
        `);
       expectNoIssues(validationResult);
    });

    test('SymbolicLabelRef text should not contain whitespace', async () => {
        const validationResult = await validate(`
        exitto *   BREAK
        `);
        const symbolicLabelRef  = findFirst(validationResult.document, isSymbolicLabelRef, true);
        expect(symbolicLabelRef).toBeDefined();
        expectError(validationResult, 'Symbolic label reference may not contain whitespace.', {
            node: symbolicLabelRef
        });
    });

    test('Issue 166 Disallow certain label names using a negative list.', async () => {
        const validationResult = await validate(`
            begin: GOTO begin
            gosub: GOTO gosub
        `);
        const nodes  = findAll(validationResult.document, isLabelDecl, true);
        expectError(validationResult, "'begin' is not allowed as label name.", {
            node: nodes[0],
            property: 'name'
        });
        expectError(validationResult, "'gosub' is not allowed as label name.", {
            node: nodes[1],
            property: 'name'
        });
    });

    test('Issue 207 about access level from method that overrides auto-getter or -setter', async () => {
        const validationResult = await validate(`
        class public Issue
            field protected Issue Test
            method public Issue getTest()
                methodret #Test
            methodend
        classend
        t! = new Issue()
        ? t!.getTest()
        `);
        expectNoIssues(validationResult);
    });

    test('Issue #222 Support INPUT with asterisk', async () => {
        const result = await validate(`
        GET_CUST_NUM:
            Input "Customer: ",c$
            Print c$
            input "Hit <CR> to enter a new customer number. ", *
            goto GET_CUST_NUM
        `, { validation: true });
        expectNoIssues(result);
    });

    test('Check BEGIN EXCEPT ok', async () => {
        const result = await validate(`
        let a = 0
        BEGIN EXCEPT a
        `, { validation: true });
        expectNoIssues(result);
    });

    test('Check BEGIN EXCEPT fail', async () => {
        const result = await validate(`
        BEGIN EXCEPT 0
        `, { validation: true });
        expectError(result, "'0' must be symbol reference or array access with ALL", {});
    });

    // Issue #206: CASE is only allowed inside a SWITCH ... SWEND block.
    test('CASE inside SWITCH is valid (multi-line)', async () => {
        const result = await validate(`
        LVL = 3
        SWITCH LVL
            CASE 0
            CASE 1; PRINT "Easy"; BREAK
            CASE DEFAULT; PRINT "Hard"; BREAK
        SWEND
        `, { validation: true });
        const caseErrors = result.diagnostics.filter(d => Diagnostic.getMessageString(d).includes('only allowed inside a SWITCH'));
        expect(caseErrors).toHaveLength(0);
    });

    test('CASE inside SWITCH is valid (single line)', async () => {
        const result = await validate(`
        LET t = 123
        SWITCH t; CASE 1; PRINT "1"; BREAK; CASE DEFAULT; PRINT "default"; SWEND
        `, { validation: true });
        const caseErrors = result.diagnostics.filter(d => Diagnostic.getMessageString(d).includes('only allowed inside a SWITCH'));
        expect(caseErrors).toHaveLength(0);
    });

    test('CASE outside SWITCH is flagged', async () => {
        const result = await validate(`
        CASE 1
        `, { validation: true });
        expectError(result, "'CASE' is only allowed inside a SWITCH block.", {});
    });

    test('CASE after SWEND (switch already closed) is flagged', async () => {
        const result = await validate(`
        SWITCH x
            CASE 1; BREAK
        SWEND
        CASE 2
        `, { validation: true });
        const caseErrors = result.diagnostics.filter(d => Diagnostic.getMessageString(d).includes('only allowed inside a SWITCH'));
        expect(caseErrors).toHaveLength(1);
        expect(caseErrors[0].message).toBe("'CASE' is only allowed inside a SWITCH block.");
    });

    test('CASE DEFAULT outside SWITCH is flagged', async () => {
        const result = await validate(`
        CASE DEFAULT
        `, { validation: true });
        expectError(result, "'CASE DEFAULT' is only allowed inside a SWITCH block.", {});
    });

    test('CASE inside SWITCH within a method body is valid', async () => {
        const result = await validate(`
        class public Foo
            method public void bar(BBjNumber n!)
                SWITCH n!
                    CASE 1; BREAK
                    CASE DEFAULT; BREAK
                SWEND
            methodend
        classend
        `, { validation: true });
        const caseErrors = result.diagnostics.filter(d => Diagnostic.getMessageString(d).includes('only allowed inside a SWITCH'));
        expect(caseErrors).toHaveLength(0);
    });

    test('Nested SWITCH blocks resolve CASE correctly', async () => {
        const result = await validate(`
        SWITCH a
            CASE 1
                SWITCH b
                    CASE 2; BREAK
                SWEND
                CASE 3; BREAK
        SWEND
        `, { validation: true });
        const caseErrors = result.diagnostics.filter(d => Diagnostic.getMessageString(d).includes('only allowed inside a SWITCH'));
        expect(caseErrors).toHaveLength(0);
    });
});

export function findAll<T extends AstNode = AstNode>(document: LangiumDocument, filter: (item: unknown) => item is T, streamAll: boolean = false): T[] {
    return (streamAll ? AstUtils.streamAllContents(document.parseResult.value) : AstUtils.streamContents(document.parseResult.value)).filter(filter).toArray();
}