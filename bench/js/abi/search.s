.intel_syntax noprefix
# One search for two built-ins. With FIND it is indexOf of a text, from its start: rax=what to look for, a value,
# rsi=the text; eax is the place or -1. Without, it is
# RegExp.prototype.test of a pattern that is plain text, after the caller found everything around it as it
# was made: eax=the regexp (inside the heap, own lastIndex an int), rsi=the text, r11d=the cell of the
# legacy static properties. Carry: not done, nothing changed. Else the zero flag says "not found".
push rsi
push r11
push rbx
push rbp
push rcx
push rdx
push r12
push r13
push r14
push r15
.ifdef FIND
xor ebp,ebp
mov r10,rax
shr r10,48
cmp r10d,0xfffc
jne no
mov eax,eax
.else
# Hidden slot 2 is the seal: bit 44 for plain text, bit 45 when letters match in both cases.
mov rbp,[rdx+rax*8+32]
bt rbp,44
jnc no
mov eax,[rdx+rax*8+16]
.endif
# Both callers compare the string tag directly in its register slot.
mov esi,esi
cmp rsi,rcx
jae no
# Neither a rope nor wide.
test BYTE PTR [rdx+rsi*8+5],3
jnz no
mov r12d,[rdx+rsi*8]
cmp r12d,4096
ja no
mov ebx,[rdx+rsi*8+8]
cmp rax,rcx
jae no
# A part of a wide text is wide, whatever its characters.
test BYTE PTR [rdx+rax*8+5],3
jnz no
mov r13d,[rdx+rax*8]
.ifdef FIND
# A text finds the empty one at once.
test r13d,r13d
jz no
cmp r13d,256
ja no
.endif
mov eax,[rdx+rax*8+8]
mov r15d,r12d
sub r15d,r13d
jb absent
# Blocks of 16 bytes are read, the last one so that it ends with the text.
lea r10,[rbx+r12]
cmp r10,16
jb no
cmp r10,[rsp+128]
ja no
add rbx,[rsp+120]
add rax,[rsp+120]
# The first character in 16 bytes, and the bit that tells its cases apart.
xor r11d,r11d
shr rbp,40
and ebp,32
movzx ecx,BYTE PTR [rax]
jz plain
mov edx,ecx
or edx,32
lea r11d,[rdx-97]
cmp r11d,26
mov r11d,0
jae plain
mov ecx,edx
mov r11d,32
plain:
imul ecx,ecx,0x01010101
movd xmm1,ecx
pshufd xmm1,xmm1,0
imul r11d,r11d,0x01010101
movd xmm2,r11d
pshufd xmm2,xmm2,0
xor r10d,r10d
block:
lea rcx,[r10+16]
cmp rcx,r12
ja last
movdqu xmm0,[rbx+r10]
por xmm0,xmm2
pcmpeqb xmm0,xmm1
pmovmskb esi,xmm0
jmp look
last:
movdqu xmm0,[rbx+r12-16]
por xmm0,xmm2
pcmpeqb xmm0,xmm1
pmovmskb esi,xmm0
sub ecx,r12d
shr esi,cl
look:
test esi,esi
jz next
candidate:
bsf r14d,esi
add r14d,r10d
cmp r14d,r15d
ja absent
# Every place that is looked at costs a unit of fuel.
cmp r8d,1
jbe no
dec r8d
lea rdx,[rbx+r14]
mov ecx,1
compare:
cmp ecx,r13d
jae found
movzx r11d,BYTE PTR [rax+rcx]
push rsi
movzx esi,BYTE PTR [rdx+rcx]
xor esi,r11d
jz same
cmp esi,ebp
jne differs
or r11d,32
sub r11d,97
cmp r11d,26
jae differs
same:
pop rsi
inc ecx
jmp compare
differs:
pop rsi
lea ecx,[rsi-1]
and esi,ecx
jnz candidate
next:
add r10d,16
cmp r10d,r15d
jbe block
absent:
.ifdef FIND
or eax,-1
.else
xor eax,eax
.endif
jmp leave
no:
stc
jmp leave
found:
.ifdef FIND
mov eax,r14d
test eax,eax
jmp leave
.else
# Where it was, for RegExp.$1 and its like, as rx_statics_lazy writes it.
mov eax,r14d
shl rax,24
lea ecx,[r14+r13]
or rax,rcx
pop r15
pop r14
pop r13
pop r12
pop rdx
pop rcx
pop rbp
pop rbx
pop r11
pop rsi
mov [rdx+r11*8+136],rax
mov [rdx+r11*8+16],rsi
mov QWORD PTR [rdx+r11*8+128],1
movabs rax,0xffffffffffff
mov [rdx+r11*8+144],rax
test eax,eax
ret
.endif
leave:
pop r15
pop r14
pop r13
pop r12
pop rdx
pop rcx
pop rbp
pop rbx
pop r11
pop rsi
ret
