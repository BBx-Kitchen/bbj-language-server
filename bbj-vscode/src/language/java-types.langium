/******************************************************************************
 * Copyright 2023 TypeFox GmbH
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 ******************************************************************************/

interface Classpath {
    classes: JavaClass[]
    packages: JavaPackage[];
}


interface NamedElement {
    name: string
}

interface JavaPackage extends NamedElement, Classpath {

}

interface Class extends NamedElement {
}

interface DocumentationInfo {
    javadoc: string
    signature?: string
}

interface Documented {
    docu?: DocumentationInfo
}

interface JavaClass extends Class, Documented {
    packageName: string;
    fields: JavaField[]
    methods: JavaMethod[]
    error?: string
    classes: JavaClass[]
    deprecated: boolean
    constructors: JavaMethod[]
    // Superclass names, nearest first, up to java.lang.Object (bug 35686: protected access)
    superClasses?: string[]
}

type JavaMember = JavaField | JavaMethod

interface JavaField extends NamedElement, Documented {
    type: string
    resolvedType?: @JavaClass
    isStatic: boolean
    deprecated: boolean
    // Only usable inside a BBj class that extends the declaring class (bug 35686)
    isProtected?: boolean
    // Fully qualified; absent when the service does not send it
    declaringClass?: string
}

interface JavaMethod extends NamedElement, Documented {
    returnType: string
    parameters: JavaMethodParameter[]
    resolvedReturnType?: @JavaClass
    isStatic: boolean
    deprecated: boolean
    // Only usable inside a BBj class that extends the declaring class (bug 35686)
    isProtected?: boolean
    // Fully qualified; absent when the service does not send it
    declaringClass?: string
}

interface JavaMethodParameter {
    name: string
    type: string
    resolvedType?: @JavaClass
    /**
     * In case of synthetic `arg` name the real name from the Javadoc if any.
     */
    realName: string
}
