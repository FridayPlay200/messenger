
package androidx.annotation;
import java.lang.annotation.*;
@Retention(RetentionPolicy.CLASS) @Target({ElementType.METHOD,ElementType.TYPE,ElementType.CONSTRUCTOR})
public @interface RequiresApi { int value() default 1; int api() default 1; }
