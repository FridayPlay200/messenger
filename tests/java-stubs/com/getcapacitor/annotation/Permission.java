
package com.getcapacitor.annotation;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME) @Target({})
public @interface Permission { String alias(); String[] strings() default {}; String name() default ""; }
